// The sports science behind the dashboard. No DOM here, so test.html can run it
// against recorded sessions. Everything that isn't a direct sensor reading is an
// estimate, and the UI labels it that way.
(function (global) {
  'use strict';

  // Fat share of energy by heart rate as a fraction of max HR, fitted to a
  // fat/carbs data field. That field splits Garmin's calories at 9 and 4 kcal/g,
  // and this table reproduces its session totals to within 0.2 g.
  const FAT_CURVE = [
    [0.4355, 1], [0.5215, 0.958], [0.5430, 0.916], [0.5645, 0.874], [0.5806, 0.842],
    [0.5968, 0.808], [0.6129, 0.772], [0.6290, 0.719], [0.6452, 0.667], [0.6613, 0.613],
    [0.6774, 0.556], [0.6935, 0.512], [0.7097, 0.472], [0.7258, 0.421], [0.7419, 0.375],
    [0.7581, 0.332], [0.7796, 0.26], [0.7957, 0.218], [0.8118, 0.177], [0.8280, 0.133],
    [0.8441, 0.11], [0.8602, 0.076], [0.8763, 0.044], [0.8925, 0.009], [0.9086, 0],
  ];

  const KCAL_PER_G_FAT = 9;
  const KCAL_PER_G_CARB = 4;
  const WATTS_PER_KCAL_MIN = 69.78;

  // Share of metabolic power that reaches the machine.
  const GROSS_EFFICIENCY = { cycling: 0.22, rowing: 0.2 };
  // Starting point for turning the fast signal into watts, refined each session.
  // Bike: the 46-minute ride's steady end. Rower: its power reads about right.
  const DEFAULT_POWER_SCALE = { cycling: 2.9, rowing: 1 };

  const CALIBRATE_AFTER_S = 180;
  const CALIBRATE_TAU_S = 240;
  const STEADY_HR_SLOPE = 5;
  // Coasting gives a near-zero signal while metabolism is still high, so
  // calibration only learns from real work and can't stray far from the start.
  const MIN_SIGNAL = { cycling: 16, rowing: 80 };
  const POWER_SCALE_LIMIT = 1.6;
  const WARMUP_S = 300;
  const DECOUPLING_MIN_S = 600;
  const ROWER_DISTANCE_SCALE = 0.25;
  const ROWER_POWER_LIMIT = 500;
  const RECOVERY_WINDOW_S = 60;
  const RECOVERY_MIN_EFFORT_S = 60;

  // Generic stand-in until the watch sends the Garmin user profile.
  const DEFAULT_PROFILE = {
    maxHr: 185,
    zones: [93, 111, 130, 148, 167, 185],
    restHr: 60,
    weightKg: 80,
    female: false,
    statute: true,
  };

  function fatFraction(hr, maxHr) {
    const h = hr / (maxHr || DEFAULT_PROFILE.maxHr);
    if (h <= FAT_CURVE[0][0]) return 1;
    for (let i = 1; i < FAT_CURVE.length; i++) {
      const [x1, y1] = FAT_CURVE[i];
      if (h <= x1) {
        const [x0, y0] = FAT_CURVE[i - 1];
        return y0 + (y1 - y0) * (h - x0) / (x1 - x0);
      }
    }
    return 0;
  }

  // Oxygen's energy value depends on the fuel: a respiratory exchange ratio of
  // 0.7 means all fat and 1.0 all carbohydrate (Weir).
  function kcalPerLitreO2(fatShare) {
    return 3.815 + 1.232 * (1 - 0.3 * fatShare);
  }

  function zoneOf(hr, zones) {
    if (hr == null || hr < zones[0]) return 0;
    for (let z = 1; z < zones.length; z++) {
      if (hr < zones[z]) return z;
    }
    return zones.length - 1;
  }

  function mean(values) {
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  }

  function median(values) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  function coefficientOfVariation(values) {
    const m = mean(values);
    if (!m) return null;
    const variance = mean(values.map((v) => (v - m) ** 2));
    return Math.sqrt(variance) / m;
  }

  function slopePerMinute(points) {
    if (points.length < 10) return null;
    const mx = mean(points.map((p) => p[0]));
    const my = mean(points.map((p) => p[1]));
    let top = 0;
    let bottom = 0;
    for (const [x, y] of points) {
      top += (x - mx) * (y - my);
      bottom += (x - mx) ** 2;
    }
    return bottom ? top / bottom * 60 : null;
  }

  class Session {
    constructor(sport, profile, powerScale) {
      this.sport = sport;
      this.profile = { ...DEFAULT_PROFILE, ...profile };
      this.points = [];
      this.t = 0;
      this.zoneSeconds = [0, 0, 0, 0, 0, 0];
      this.fatG = 0;
      this.carbG = 0;
      this.trimp = 0;
      this.lastKcal = null;
      this.powerScale = powerScale || DEFAULT_POWER_SCALE[sport] || 1;
      this.metabolicKcalMin = null;
      this.speedEma = null;
      this.cadenceEma = null;
      this.rowerPowers = [];
      this.recovery = null;
      this.lastRecovery = null;
      this.activeSince = null;
      this.latest = {};
    }

    push(s) {
      const dt = this.points.length ? Math.min(5, Math.max(0, s.t - this.t)) : 0;
      this.t = s.t;
      this.latest = s;

      const speed = this.updateSpeed(s, dt);
      const rate = this.updateRate(s, dt);
      const hr = s.hr;

      if (hr != null) {
        const z = zoneOf(hr, this.profile.zones);
        this.zoneSeconds[z] += dt;
        this.addTrimp(hr, dt);
      }
      this.updateFuel(s);
      this.updateMetabolic(s, dt);
      const power = this.updatePower(s, speed, dt);
      this.updateRecovery(s, speed, rate);

      this.points.push({
        t: s.t, hr, speed, rate, power, kcal: s.kcal,
        distance: this.distanceOf(s), strokes: s.strokes,
        zone: hr != null ? zoneOf(hr, this.profile.zones) : null,
        fatG: this.fatG, carbG: this.carbG,
      });
    }

    distanceOf(s) {
      if (this.sport === 'rowing') {
        return s.rowerDistance != null ? s.rowerDistance * ROWER_DISTANCE_SCALE : null;
      }
      return s.distance;
    }

    windowed(seconds) {
      const from = this.t - seconds;
      let i = this.points.length;
      while (i > 0 && this.points[i - 1].t >= from) i--;
      return this.points.slice(i);
    }

    updateSpeed(s, dt) {
      if (this.sport === 'rowing') {
        // The rower's own pace swings wildly on 7-second steps, so pace comes
        // from its distance counter instead, which also keeps the two consistent.
        const now = this.distanceOf(s);
        const past = this.windowed(20).find((p) => p.distance != null);
        if (now == null || !past || s.t <= past.t) return null;
        return Math.max(0, now - past.distance) / (s.t - past.t);
      }
      if (s.speed == null) return this.speedEma;
      const a = dt ? 1 - Math.exp(-dt / 4) : 1;
      this.speedEma = this.speedEma == null ? s.speed : this.speedEma + a * (s.speed - this.speedEma);
      return this.speedEma;
    }

    updateRate(s, dt) {
      if (this.sport === 'rowing') {
        const past = this.windowed(30).find((p) => p.strokes != null);
        if (s.strokes == null || !past || s.t - past.t < 10) return s.strokeRate;
        return (s.strokes - past.strokes) * 60 / (s.t - past.t);
      }
      if (s.cadence == null) return this.cadenceEma;
      const a = dt ? 1 - Math.exp(-dt / 3) : 1;
      this.cadenceEma = this.cadenceEma == null ? s.cadence : this.cadenceEma + a * (s.cadence - this.cadenceEma);
      return this.cadenceEma;
    }

    addTrimp(hr, dt) {
      const { restHr, maxHr, female } = this.profile;
      const reserve = Math.min(1, Math.max(0, (hr - restHr) / (maxHr - restHr)));
      const weighting = female ? 0.86 * Math.exp(1.67 * reserve) : 0.64 * Math.exp(1.92 * reserve);
      this.trimp += dt / 60 * reserve * weighting;
    }

    updateFuel(s) {
      if (s.kcal == null) return;
      if (this.lastKcal != null && s.kcal > this.lastKcal && s.hr != null) {
        const burned = s.kcal - this.lastKcal;
        const share = fatFraction(s.hr, this.profile.maxHr);
        this.fatG += burned * share / KCAL_PER_G_FAT;
        this.carbG += burned * (1 - share) / KCAL_PER_G_CARB;
      }
      this.lastKcal = s.kcal;
    }

    updateMetabolic(s, dt) {
      let rate = s.energyRate;
      if (rate == null) {
        const past = this.windowed(60).find((p) => p.kcal != null);
        if (s.kcal == null || !past || s.t - past.t < 30) return;
        rate = (s.kcal - past.kcal) * 60 / (s.t - past.t);
      }
      const a = dt ? 1 - Math.exp(-dt / 20) : 1;
      this.metabolicKcalMin = this.metabolicKcalMin == null
        ? rate : this.metabolicKcalMin + a * (rate - this.metabolicKcalMin);
    }

    // Power blends two signals. Speed or the rower's reading reacts instantly but
    // has no true scale; metabolic power has the true scale but lags by minutes.
    // The fast signal gives the shape, and steady stretches slowly correct its
    // scale, so the estimate is both responsive and anchored to the body.
    updatePower(s, speed, dt) {
      const signal = this.powerSignal(s, speed);
      if (signal == null) return null;

      const slope = this.hrSlope();
      const steady = slope != null && Math.abs(slope) < STEADY_HR_SLOPE;
      const working = signal >= (MIN_SIGNAL[this.sport] || 0);
      if (this.metabolicKcalMin && working && steady && s.t > CALIBRATE_AFTER_S && dt) {
        const efficiency = GROSS_EFFICIENCY[this.sport] || 0.2;
        const target = this.metabolicKcalMin * WATTS_PER_KCAL_MIN * efficiency / signal;
        const base = DEFAULT_POWER_SCALE[this.sport] || 1;
        const next = this.powerScale + (target - this.powerScale) * dt / CALIBRATE_TAU_S;
        this.powerScale = Math.min(base * POWER_SCALE_LIMIT, Math.max(base / POWER_SCALE_LIMIT, next));
      }
      return signal * this.powerScale;
    }

    powerSignal(s, speed) {
      if (this.sport === 'rowing') {
        if (s.rowerPower != null && s.rowerPower <= ROWER_POWER_LIMIT) {
          this.rowerPowers.push(s.rowerPower);
          if (this.rowerPowers.length > 9) this.rowerPowers.shift();
        }
        return median(this.rowerPowers);
      }
      return speed != null ? speed * speed : null;
    }

    hrSlope() {
      const points = this.windowed(60).filter((p) => p.hr != null);
      return slopePerMinute(points.map((p) => [p.t, p.hr]));
    }

    // HR drop in the minute after stopping is a classic fitness marker.
    updateRecovery(s, speed, rate) {
      const moving = this.sport === 'rowing' ? (rate || 0) > 5 : (speed || 0) > 0.5;
      if (moving && s.running !== false) {
        if (this.activeSince == null) this.activeSince = s.t;
        this.recovery = null;
        return;
      }
      if (this.recovery == null) {
        if (this.activeSince != null && s.t - this.activeSince >= RECOVERY_MIN_EFFORT_S && s.hr != null) {
          this.recovery = { startHr: s.hr, startT: s.t };
        }
        this.activeSince = null;
      } else if (s.t - this.recovery.startT >= RECOVERY_WINDOW_S && s.hr != null) {
        this.lastRecovery = this.recovery.startHr - s.hr;
        this.recovery = null;
      }
    }

    // What each heartbeat buys. On the bike that's estimated power. The rower's
    // power reading climbs with stroke rate even when speed doesn't, which made
    // a real 4% drift read as -15%, so rowing uses speed instead.
    outputOf(p) {
      return this.sport === 'rowing' ? p.speed : p.power;
    }

    // Output per heartbeat, comparing the start and end of the work after warm-up.
    decoupling() {
      if (this.t < DECOUPLING_MIN_S) return null;
      const work = this.points.filter((p) => p.t >= WARMUP_S && this.outputOf(p) != null && p.hr);
      const half = Math.floor(work.length / 2);
      const efficiency = (part) => mean(part.map((p) => this.outputOf(p))) / mean(part.map((p) => p.hr));
      const first = efficiency(work.slice(0, half));
      const second = efficiency(work.slice(half));
      return first ? (first - second) / first * 100 : null;
    }

    snapshot() {
      const p = this.points[this.points.length - 1] || {};
      const s = this.latest;
      const { maxHr, zones, weightKg } = this.profile;
      const hr = s.hr;
      const recent = this.windowed(180).filter((q) => this.outputOf(q) != null && q.hr);
      const fatShare = hr != null ? fatFraction(hr, maxHr) : null;
      const kcalMin = s.energyRate != null ? s.energyRate : this.metabolicKcalMin;

      const out = {
        sport: this.sport,
        t: this.t,
        hr,
        zone: zoneOf(hr, zones),
        percentMax: hr != null ? hr / maxHr * 100 : null,
        hrSlope: this.hrSlope(),
        speed: p.speed,
        rate: p.rate,
        distance: p.distance,
        power: p.power,
        kcal: s.kcal,
        kcalMin,
        fatG: this.fatG,
        carbG: this.carbG,
        fatShare,
        fatRate: kcalMin != null && fatShare != null ? kcalMin * 60 * fatShare / KCAL_PER_G_FAT : null,
        carbRate: kcalMin != null && fatShare != null ? kcalMin * 60 * (1 - fatShare) / KCAL_PER_G_CARB : null,
        trimp: this.trimp,
        trainingEffect: s.trainingEffect,
        zoneSeconds: this.zoneSeconds,
        decoupling: this.decoupling(),
        recovery: this.lastRecovery,
        recovering: this.recovery != null,
        // Watts per beat on the bike, metres per beat on the rower.
        efficiency: recent.length > 30
          ? mean(recent.map((q) => this.outputOf(q))) / mean(recent.map((q) => q.hr))
            * (this.sport === 'rowing' ? 60 : 1) : null,
      };

      if (kcalMin != null && fatShare != null) {
        const vo2 = kcalMin / kcalPerLitreO2(fatShare) * 1000 / weightKg;
        out.vo2 = vo2;
        out.mets = vo2 / 3.5;
      }

      const rate = p.rate;
      const speed = p.speed;
      if (this.sport === 'rowing') {
        if (rate > 0 && speed != null) out.distancePerStroke = speed * 60 / rate;
        if (rate > 0 && p.power != null) out.workPerStroke = p.power * 60 / rate;
        if (rate > 0 && hr) out.beatsPerStroke = hr / rate;
      } else {
        if (rate > 0 && speed != null) out.development = speed * 60 / rate;
        if (speed > 0.5 && hr) out.beatsPerKm = hr * 60 / (speed * 3.6);
        const rates = this.windowed(60).map((q) => q.rate).filter((v) => v > 0);
        if (rates.length > 30) out.cadenceSteadiness = 100 - coefficientOfVariation(rates) * 100;
      }
      out.insight = this.insight(out);
      return out;
    }

    // One plain-language read of the moment, most useful message first.
    insight(o) {
      if (o.recovering) return { title: 'Recovering', text: 'Measuring your 60-second heart rate drop. Stay stopped to see the result.' };
      if (o.t < WARMUP_S) return { title: 'Warming up', text: 'Heart rate and efficiency readings settle over the first few minutes.' };
      if (o.zone === 5 && this.zoneSeconds[5] > 60) {
        return { title: 'Above threshold', text: `${Math.round(this.zoneSeconds[5] / 60)} min in zone 5, burning almost only carbohydrate. Hard to hold for long.` };
      }
      if (o.decoupling != null && o.decoupling > 5) {
        return { title: 'Heart rate drifting', text: `Your heart is working ${o.decoupling.toFixed(1)}% harder for the same output than earlier. Usually heat, fatigue or fuel.` };
      }
      if (o.carbRate > 120 && o.t > 3600) {
        return { title: 'Consider fueling', text: `Burning about ${Math.round(o.carbRate)} g of carbs an hour. Riders usually take in 30 to 60 g an hour past 90 minutes.` };
      }
      if (o.hrSlope != null && Math.abs(o.hrSlope) < 1.5) {
        return { title: 'Locked in', text: `Heart rate is steady in zone ${o.zone}. Fat is covering about ${Math.round((o.fatShare || 0) * 100)}% of your energy.` };
      }
      if (o.hrSlope != null && o.hrSlope > 3) {
        return { title: 'Building', text: `Heart rate climbing ${o.hrSlope.toFixed(1)} bpm a minute.` };
      }
      return { title: 'Settling', text: 'Heart rate easing back from the last effort.' };
    }
  }

  global.Science = { Session, fatFraction, zoneOf, DEFAULT_PROFILE, ROWER_DISTANCE_SCALE };
})(window);
