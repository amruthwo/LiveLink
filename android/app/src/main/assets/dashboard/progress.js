// Motivation: XP, levels, weekly-goal streaks, trophies, personal records and
// trends. Everything is derived from a log of workout summaries, so it can be
// recomputed at any time; only trophy dates and the weight log are history that
// can't be rebuilt. No DOM here, so it can be tested on its own.
(function (global) {
  'use strict';

  const DAY = 86400000;
  const WEEK = 7 * DAY;
  const MILES = 1609.344;
  const DEFAULT_GOAL = 150;
  const FREEZE_EVERY_WEEKS = 4;
  const MAX_FREEZES = 2;
  const BASE_XP = 10;
  const HIIT_BONUS_XP = 15;

  const LEVEL_TITLES = [
    'Couch Escapee', 'Warm-Up Rookie', 'Sweat Apprentice', 'Cardio Cadet', 'Interval Initiate',
    'Steady Grinder', 'Zone Explorer', 'Pace Setter', 'Iron Lungs', 'Calorie Crusher',
    'Heart Hero', 'Endurance Engine', 'Threshold Tamer', 'Machine', 'Legend',
  ];

  function defaultState() {
    return {
      version: 1,
      settings: { weeklyGoal: DEFAULT_GOAL, beeps: true, voice: true },
      log: {},
      trophies: {},
      weights: [],
      restingHr: [],
      pendingHiit: null,
    };
  }

  function load(json) {
    let state = defaultState();
    try {
      if (json) {
        const saved = JSON.parse(json);
        state = { ...state, ...saved, settings: { ...state.settings, ...(saved.settings || {}) } };
      }
    } catch (e) {
      // A damaged file starts fresh rather than breaking the app.
    }
    return state;
  }

  // Weeks run Monday to Sunday in local time.
  function weekStart(ms) {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  }

  function dayStart(ms) {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  // Turns a finished session into the summary the log keeps forever, long after
  // the raw file has been pruned. Active minutes follow Garmin's intensity
  // minutes: zones 2-3 count once, zones 4-5 twice.
  function summarize(session, id, startMs, sport) {
    const o = session.snapshot();
    const points = session.points;
    const t0 = points.length ? points[0].t : 0;
    const seconds = Math.round(o.t - t0);
    const z = o.zoneSeconds;
    const moderate = (z[2] + z[3]) / 60;
    const vigorous = (z[4] + z[5]) / 60;
    const heart = points.map((p) => p.hr).filter((v) => v);
    const lastDistance = [...points].reverse().find((p) => p.distance != null);
    const meters = lastDistance ? lastDistance.distance : 0;
    const entry = {
      id,
      startMs,
      sport,
      seconds,
      activeMin: Math.round(moderate + vigorous * 2),
      vigorousMin: Math.round(vigorous),
      zoneSeconds: z.map((s) => Math.round(s)),
      kcal: o.kcal || 0,
      meters: Math.round(meters),
      avgHr: heart.length ? Math.round(heart.reduce((a, b) => a + b, 0) / heart.length) : null,
      maxHr: heart.length ? Math.max(...heart) : null,
      trimp: Math.round(o.trimp),
      trainingEffect: o.trainingEffect,
      decoupling: o.decoupling != null ? Math.round(o.decoupling * 10) / 10 : null,
      recovery: o.recovery,
      fatG: Math.round(o.fatG * 10) / 10,
      carbG: Math.round(o.carbG * 10) / 10,
    };
    if (seconds > 0 && meters > 0) entry.speed = meters / seconds;
    if (entry.avgHr && entry.speed) entry.speedPerBeat = entry.speed / entry.avgHr;
    return entry;
  }

  // Effort for phone-only sessions, in METs (Compendium of Physical Activities).
  const ROUTINE_METS = { hiit: 8, strength: 5, stretch: 2.5 };

  // What kind of session an entry was: a phone routine names it, otherwise the
  // watch's sport does.
  function kindOf(entry) {
    if (entry.hiit) return entry.hiit.kind || 'hiit';
    return entry.sport;
  }

  // A routine done without the watch: no heart rate, so the work time counts
  // as active minutes (except stretching, which isn't cardio) and calories
  // come from a MET estimate.
  function summarizeHiitOnly(result, weightKg) {
    const kind = result.kind || 'hiit';
    const minutes = kind === 'stretch' ? 0 : result.workSeconds / 60;
    return {
      id: `hiit_${result.startMs}`,
      startMs: result.startMs,
      sport: 'hiit',
      seconds: Math.round((result.endMs - result.startMs) / 1000),
      activeMin: Math.round(minutes),
      vigorousMin: 0,
      zoneSeconds: [0, 0, 0, 0, 0, 0],
      kcal: Math.round(ROUTINE_METS[kind] * 3.5 * (weightKg || 80) / 200 * (result.endMs - result.startMs) / 60000),
      kcalEstimated: true,
      meters: 0,
      hiit: result,
    };
  }

  function xpOf(entry) {
    let xp = BASE_XP + (entry.activeMin || 0);
    if (entry.hiit && entry.hiit.completed >= entry.hiit.total) xp += HIIT_BONUS_XP;
    return xp;
  }

  // Each level needs a little more than the last: 100 XP, then 125, 150...
  function levelOf(totalXp) {
    let level = 1;
    let floor = 0;
    let need = 100;
    while (totalXp >= floor + need) {
      floor += need;
      level += 1;
      need = 100 + 25 * (level - 1);
    }
    return {
      level,
      title: LEVEL_TITLES[Math.min(level - 1, LEVEL_TITLES.length - 1)],
      into: totalXp - floor,
      need,
    };
  }

  function entries(state) {
    return Object.values(state.log).sort((a, b) => a.startMs - b.startMs);
  }

  // Active minutes per week, oldest first, including empty weeks.
  function weeks(state, now) {
    const list = entries(state);
    const current = weekStart(now);
    const first = list.length ? weekStart(list[0].startMs) : current;
    const totals = new Map();
    for (const e of list) {
      const w = weekStart(e.startMs);
      const t = totals.get(w) || { minutes: 0, workouts: 0, kcal: 0 };
      t.minutes += e.activeMin || 0;
      t.workouts += 1;
      t.kcal += e.kcal || 0;
      totals.set(w, t);
    }
    const out = [];
    for (let w = first; w <= current; w = weekStart(w + WEEK + DAY / 2)) {
      out.push({ start: w, ...(totals.get(w) || { minutes: 0, workouts: 0, kcal: 0 }) });
    }
    return out;
  }

  // Walks every finished week: meeting the goal grows the streak, and every
  // fourth goal week earns a freeze (up to two). A missed week spends a freeze
  // if there is one, and otherwise resets the streak. The current week only
  // ever adds -- it can't break a streak until it's over.
  function streak(state, now) {
    const goal = state.settings.weeklyGoal || DEFAULT_GOAL;
    const all = weeks(state, now);
    let count = 0;
    let freezes = 0;
    let best = 0;
    let goalWeeks = 0;
    const frozen = [];
    for (const w of all.slice(0, -1)) {
      if (w.minutes >= goal) {
        count += 1;
        goalWeeks += 1;
        if (goalWeeks % FREEZE_EVERY_WEEKS === 0) freezes = Math.min(MAX_FREEZES, freezes + 1);
      } else if (count > 0 && freezes > 0) {
        freezes -= 1;
        frozen.push(w.start);
      } else {
        count = 0;
      }
      best = Math.max(best, count);
    }
    const thisWeek = all[all.length - 1];
    const metThisWeek = thisWeek.minutes >= goal;
    if (metThisWeek) {
      count += 1;
      goalWeeks += 1;
    }
    return {
      weeks: count,
      best: Math.max(best, count),
      freezes,
      frozen,
      goal,
      thisWeek: thisWeek.minutes,
      metThisWeek,
      goalWeeks,
    };
  }

  function totals(state) {
    const list = entries(state);
    const sum = (f) => list.reduce((a, e) => a + (f(e) || 0), 0);
    return {
      workouts: list.length,
      xp: sum(xpOf),
      kcal: sum((e) => e.kcal),
      minutes: sum((e) => e.seconds) / 60,
      bikeMeters: sum((e) => (e.sport === 'bike' ? e.meters : 0)),
      rowMeters: sum((e) => (e.sport === 'row' ? e.meters : 0)),
      hiit: list.filter((e) => kindOf(e) === 'hiit').length,
      strength: list.filter((e) => kindOf(e) === 'strength').length,
      stretch: list.filter((e) => kindOf(e) === 'stretch').length,
      rides: list.filter((e) => e.sport === 'bike').length,
      rows: list.filter((e) => e.sport === 'row').length,
      fatG: sum((e) => e.fatG),
    };
  }

  // Best-ever values. Speed and pace need a real session (10+ minutes) so a
  // quick test can't set them.
  const RECORDS = [
    { id: 'longest', name: 'Longest workout', unit: 'min', pick: (e) => e.seconds / 60, digits: 0 },
    { id: 'kcal', name: 'Most calories', unit: 'kcal', pick: (e) => e.kcal, digits: 0 },
    { id: 'active', name: 'Most active minutes', unit: 'min', pick: (e) => e.activeMin, digits: 0 },
    { id: 'rideDistance', name: 'Longest ride', unit: 'mi', pick: (e) => (e.sport === 'bike' ? e.meters / MILES : null), digits: 1 },
    { id: 'rideSpeed', name: 'Fastest ride', unit: 'mph', pick: (e) => (e.sport === 'bike' && e.seconds >= 600 && e.speed ? e.speed * 2.23694 : null), digits: 1 },
    { id: 'rowDistance', name: 'Longest row', unit: 'm', pick: (e) => (e.sport === 'row' ? e.meters : null), digits: 0 },
    { id: 'rowPace', name: 'Fastest row pace', unit: '/500 m', pick: (e) => (e.sport === 'row' && e.seconds >= 600 && e.speed ? 500 / e.speed : null), lower: true, pace: true },
    { id: 'recovery', name: 'Best HR recovery', unit: 'bpm', pick: (e) => e.recovery, digits: 0 },
  ];

  function records(state) {
    const out = [];
    for (const r of RECORDS) {
      let best = null;
      for (const e of entries(state)) {
        const v = r.pick(e);
        if (v == null || !Number.isFinite(v) || v <= 0) continue;
        if (!best || (r.lower ? v < best.value : v > best.value)) best = { value: v, startMs: e.startMs, id: e.id };
      }
      out.push({ ...r, best });
    }
    return out;
  }

  // The records a new workout set, for the celebration screen.
  function recordsSetBy(state, entry) {
    const without = { ...state, log: { ...state.log } };
    delete without.log[entry.id];
    const before = records(without);
    return records(state).filter((r, i) => r.best && r.best.id === entry.id && before[i].best);
  }

  const hour = (e) => new Date(e.startMs).getHours();

  // Each trophy checks the whole picture, so earning order doesn't matter and
  // restoring a backup re-awards anything missing.
  const TROPHIES = [
    { id: 'first', icon: '\u{1F45F}', name: 'First Step', desc: 'Finish your first workout.', test: (c) => c.t.workouts >= 1 },
    { id: 'w10', icon: '\u{1F51F}', name: 'Ten Down', desc: 'Finish 10 workouts.', test: (c) => c.t.workouts >= 10, progress: (c) => [c.t.workouts, 10] },
    { id: 'w25', icon: '\u{1F949}', name: 'Bronze Habit', desc: 'Finish 25 workouts.', test: (c) => c.t.workouts >= 25, progress: (c) => [c.t.workouts, 25] },
    { id: 'w50', icon: '\u{1F948}', name: 'Silver Habit', desc: 'Finish 50 workouts.', test: (c) => c.t.workouts >= 50, progress: (c) => [c.t.workouts, 50] },
    { id: 'w100', icon: '\u{1F947}', name: 'Golden Century', desc: 'Finish 100 workouts.', test: (c) => c.t.workouts >= 100, progress: (c) => [c.t.workouts, 100] },
    { id: 'ride', icon: '\u{1F6B4}', name: 'Wheels Up', desc: 'Finish a ride.', test: (c) => c.t.rides >= 1 },
    { id: 'row', icon: '\u{1F6A3}', name: 'All Aboard', desc: 'Finish a row.', test: (c) => c.t.rows >= 1 },
    { id: 'hiit', icon: '\u{26A1}', name: 'Interval Initiate', desc: 'Finish a HIIT workout.', test: (c) => c.t.hiit >= 1 },
    { id: 'hiitFull', icon: '\u{1F525}', name: 'No Skips', desc: 'Complete every interval of the full HIIT routine.', test: (c) => c.list.some((e) => e.hiit && e.hiit.routine === 'full' && e.hiit.completed >= e.hiit.total) },
    { id: 'hiit10', icon: '\u{1F94B}', name: 'HIIT Regular', desc: 'Finish 10 HIIT workouts.', test: (c) => c.t.hiit >= 10, progress: (c) => [c.t.hiit, 10] },
    { id: 'strength', icon: '\u{1F4AA}', name: 'Strong Foundation', desc: 'Finish a Strength workout.', test: (c) => c.t.strength >= 1 },
    { id: 'strength10', icon: '\u{1F3CB}', name: 'Built Different', desc: 'Finish 10 Strength workouts.', test: (c) => c.t.strength >= 10, progress: (c) => [c.t.strength, 10] },
    { id: 'stretch', icon: '\u{1F9D8}', name: 'Bendy', desc: 'Finish a Stretch session.', test: (c) => c.t.stretch >= 1 },
    { id: 'stretch10', icon: '\u{1F938}', name: 'Rubber Band', desc: 'Finish 10 Stretch sessions.', test: (c) => c.t.stretch >= 10, progress: (c) => [c.t.stretch, 10] },
    { id: 'complete', icon: '\u{1F9E9}', name: 'Complete Athlete', desc: 'Do cardio, Strength and Stretch in the same week.', test: (c) => c.w.some((w) => {
      const kinds = new Set(c.list.filter((e) => weekStart(e.startMs) === w.start).map(kindOf));
      return kinds.has('strength') && kinds.has('stretch') && ['bike', 'row', 'hiit'].some((k) => kinds.has(k));
    }) },
    { id: 'bike50', icon: '\u{1F3C1}', name: 'Road to Nowhere', desc: 'Ride 50 miles in total.', test: (c) => c.t.bikeMeters >= 50 * MILES, progress: (c) => [c.t.bikeMeters / MILES, 50] },
    { id: 'bike250', icon: '\u{1F30E}', name: 'Cross-Country', desc: 'Ride 250 miles in total.', test: (c) => c.t.bikeMeters >= 250 * MILES, progress: (c) => [c.t.bikeMeters / MILES, 250] },
    { id: 'row10k', icon: '\u{1F30A}', name: 'Open Water', desc: 'Row 10 km in total.', test: (c) => c.t.rowMeters >= 10000, progress: (c) => [c.t.rowMeters / 1000, 10] },
    { id: 'rowMarathon', icon: '\u{1F3DD}', name: 'Marathon Oars', desc: 'Row 42.2 km in total.', test: (c) => c.t.rowMeters >= 42195, progress: (c) => [c.t.rowMeters / 1000, 42.2] },
    { id: 'kcal500', icon: '\u{1F355}', name: 'Pizza Earned', desc: 'Burn 500 kcal in one workout.', test: (c) => c.list.some((e) => e.kcal >= 500) },
    { id: 'kcal10k', icon: '\u{1F30B}', name: 'Furnace', desc: 'Burn 10,000 kcal in total.', test: (c) => c.t.kcal >= 10000, progress: (c) => [c.t.kcal, 10000] },
    { id: 'fat25', icon: '\u{1F9C8}', name: 'Butter Melter', desc: 'Burn 25 g of fat in one workout.', test: (c) => c.list.some((e) => e.fatG >= 25) },
    { id: 'hour', icon: '\u{231B}', name: 'Hour of Power', desc: 'Work out for an hour straight.', test: (c) => c.list.some((e) => e.seconds >= 3600) },
    { id: 'goal', icon: '\u{1F3AF}', name: 'Goal Getter', desc: 'Hit your weekly goal.', test: (c) => c.s.goalWeeks >= 1 },
    { id: 'double', icon: '\u{1F680}', name: 'Overachiever', desc: 'Double your weekly goal.', test: (c) => c.w.some((w) => w.minutes >= c.s.goal * 2) },
    { id: 'streak4', icon: '\u{1F4C5}', name: 'Month Strong', desc: 'Reach a 4-week streak.', test: (c) => c.s.best >= 4, progress: (c) => [c.s.best, 4] },
    { id: 'streak12', icon: '\u{1F3C6}', name: 'Quarter Champion', desc: 'Reach a 12-week streak.', test: (c) => c.s.best >= 12, progress: (c) => [c.s.best, 12] },
    { id: 'red', icon: '\u{1F6A8}', name: 'Red Zone', desc: 'Spend 2 minutes in zone 5.', test: (c) => c.list.some((e) => (e.zoneSeconds || [])[5] >= 120) },
    { id: 'steady', icon: '\u{1F9CA}', name: 'Cool Customer', desc: 'Keep decoupling under 5% for 30+ minutes.', test: (c) => c.list.some((e) => e.decoupling != null && e.decoupling < 5 && e.seconds >= 1800) },
    { id: 'recovery', icon: '\u{1F493}', name: 'Bounce Back', desc: 'Drop 30 bpm in a minute of recovery.', test: (c) => c.list.some((e) => e.recovery >= 30) },
    { id: 'early', icon: '\u{1F305}', name: 'Early Bird', desc: 'Start a workout before 7 AM.', test: (c) => c.list.some((e) => hour(e) < 7) },
    { id: 'night', icon: '\u{1F989}', name: 'Night Owl', desc: 'Start a workout after 9 PM.', test: (c) => c.list.some((e) => hour(e) >= 21) },
    { id: 'weekend', icon: '\u{1F389}', name: 'Weekend Warrior', desc: 'Work out on Saturday and Sunday of the same weekend.', test: (c) => c.list.some((a) => new Date(a.startMs).getDay() === 6 && c.list.some((b) => new Date(b.startMs).getDay() === 0 && b.startMs > a.startMs && b.startMs - a.startMs < 2 * DAY)) },
    { id: 'comeback', icon: '\u{1F504}', name: 'Comeback Kid', desc: 'Return after two weeks off.', test: (c) => c.list.some((e, i) => i > 0 && e.startMs - c.list[i - 1].startMs >= 14 * DAY) },
    { id: 'variety', icon: '\u{1F308}', name: 'Triple Threat', desc: 'Ride, row and do HIIT in the same week.', test: (c) => c.w.some((w) => ['bike', 'row', 'hiit'].every((kind) => c.list.some((e) => kindOf(e) === kind && weekStart(e.startMs) === w.start))) },
    { id: 'level5', icon: '\u{2B50}', name: 'Rising Star', desc: 'Reach level 5.', test: (c) => c.l.level >= 5, progress: (c) => [c.l.level, 5] },
    { id: 'level10', icon: '\u{1F31F}', name: 'Superstar', desc: 'Reach level 10.', test: (c) => c.l.level >= 10, progress: (c) => [c.l.level, 10] },
  ];

  function context(state, now) {
    const t = totals(state);
    return { list: entries(state), t, s: streak(state, now), w: weeks(state, now), l: levelOf(t.xp) };
  }

  // Records newly earned trophies with the time they were earned and returns them.
  function awardTrophies(state, now) {
    const c = context(state, now);
    const fresh = [];
    for (const trophy of TROPHIES) {
      if (!state.trophies[trophy.id] && trophy.test(c)) {
        state.trophies[trophy.id] = now;
        fresh.push(trophy);
      }
    }
    return fresh;
  }

  function trophyList(state, now) {
    const c = context(state, now);
    return TROPHIES.map((trophy) => {
      const progress = trophy.progress ? trophy.progress(c) : null;
      return { ...trophy, earnedMs: state.trophies[trophy.id] || null, progress };
    });
  }

  // Logs a value at most once per day, so watch reconnects don't flood the log.
  function logDaily(list, now, value) {
    if (!value) return false;
    const today = dayStart(now);
    const last = list[list.length - 1];
    if (last && dayStart(last.t) === today) {
      if (last.v === value) return false;
      last.v = value;
      return true;
    }
    list.push({ t: now, v: value });
    return true;
  }

  // A trend that ignores day-to-day water swings: each reading moves the line
  // a tenth of the way, as in John Walker's Hacker's Diet.
  function smoothed(list) {
    let trend = null;
    return list.map((p) => {
      trend = trend == null ? p.v : trend + 0.1 * (p.v - trend);
      return { t: p.t, v: p.v, trend };
    });
  }


  // One year of days for the calendar heatmap: what was done each day, plus the
  // weekly-goal and freeze state of the week it falls in.
  function yearDays(state, year, now) {
    const goal = state.settings.weeklyGoal || DEFAULT_GOAL;
    const byDay = new Map();
    for (const e of entries(state)) {
      const d = new Date(e.startMs);
      if (d.getFullYear() !== year) continue;
      const key = dayStart(e.startMs);
      const day = byDay.get(key) || { kcal: 0, activeMin: 0, xp: 0, seconds: 0, entries: [] };
      day.kcal += e.kcal || 0;
      day.activeMin += e.activeMin || 0;
      day.xp += xpOf(e);
      day.seconds += e.seconds || 0;
      day.entries.push(e);
      byDay.set(key, day);
    }
    const weekMinutes = new Map(weeks(state, now).map((w) => [w.start, w.minutes]));
    const frozen = new Set(streak(state, now).frozen);
    const today = dayStart(now);
    const days = [];
    for (let d = new Date(year, 0, 1); d.getFullYear() === year; d.setDate(d.getDate() + 1)) {
      const ms = d.getTime();
      const w = weekStart(ms);
      const minutes = weekMinutes.get(w) || 0;
      days.push({
        ms,
        month: d.getMonth(),
        date: d.getDate(),
        weekday: (d.getDay() + 6) % 7,
        future: ms > today,
        today: ms === today,
        goalWeek: minutes >= goal,
        frozenWeek: frozen.has(w),
        ...(byDay.get(ms) || { kcal: 0, activeMin: 0, xp: 0, seconds: 0, entries: [] }),
      });
    }
    const active = days.filter((d) => d.entries.length);
    let run = 0;
    let longestRun = 0;
    for (const d of days) {
      run = d.entries.length ? run + 1 : 0;
      longestRun = Math.max(longestRun, run);
    }
    const yearWeeks = new Map();
    for (const d of days) if (!d.future || d.today) yearWeeks.set(weekStart(d.ms), weekMinutes.get(weekStart(d.ms)) || 0);
    return {
      year,
      days,
      goal,
      summary: {
        workouts: active.reduce((a, d) => a + d.entries.length, 0),
        activeDays: active.length,
        kcal: Math.round(active.reduce((a, d) => a + d.kcal, 0)),
        activeMin: active.reduce((a, d) => a + d.activeMin, 0),
        bestWeek: Math.max(0, ...yearWeeks.values()),
        goalWeeks: [...yearWeeks.values()].filter((m) => m >= goal).length,
        longestRun,
        yearGoal: goal * 52,
      },
    };
  }

  // The day value that counts as full colour: the 95th-percentile day, so one
  // huge workout doesn't wash out every other day.
  function heatCap(values, floor) {
    const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
    if (!sorted.length) return floor;
    return Math.max(floor, sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]);
  }

  global.Progress = {
    defaultState, load, summarize, summarizeHiitOnly, kindOf, xpOf, levelOf, weeks, streak, totals,
    records, recordsSetBy, awardTrophies, trophyList, logDaily, smoothed, weekStart, entries, TROPHIES,
    yearDays, heatCap, dayStart,
  };
})(window);
