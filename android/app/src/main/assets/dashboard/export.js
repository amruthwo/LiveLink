// Turns a finished session into a spreadsheet-friendly CSV: a summary block,
// then one row per second with titled columns and units.
(function (global) {
  'use strict';

  const MILES = 1609.344;

  function cell(value) {
    const text = value == null ? '' : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function row(values) {
    return values.map(cell).join(',');
  }

  function clock(seconds) {
    const s = Math.max(0, Math.round(seconds));
    const pad = (v) => String(v).padStart(2, '0');
    return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  }

  // Pace reads as minutes and seconds per 500 m, like a rowing console.
  function pace(secondsPer500) {
    const s = Math.round(secondsPer500);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  const round = (value, digits) => (value == null || !Number.isFinite(value) ? '' : Number(value.toFixed(digits)));
  const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

  function build(session, startMs, statute) {
    const rowing = session.sport === 'rowing';
    const o = session.snapshot();
    const points = session.points;
    const t0 = points.length ? points[0].t : 0;
    const start = new Date(startMs || Date.now());

    const distanceUnit = statute ? 'mi' : 'km';
    const distanceOf = (meters) => (meters == null ? null : meters / (statute ? MILES : 1000));
    const speedUnit = statute ? 'mph' : 'km/h';
    const speedOf = (mps) => (mps == null ? null : mps * (statute ? 2.23694 : 3.6));
    const lastDistance = [...points].reverse().find((p) => p.distance != null);
    const meters = lastDistance ? lastDistance.distance : null;
    const duration = o.t - t0;

    const heartRates = points.map((p) => p.hr).filter((v) => v);
    const rates = points.map((p) => p.rate).filter((v) => v > 0);
    const powers = points.map((p) => p.power).filter((v) => v > 0);

    const summary = [
      ['LiveLink workout'],
      ['Sport', rowing ? 'Indoor rowing' : 'Indoor cycling'],
      ['Start', start.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })],
      ['Duration', clock(duration)],
      [`Distance (${rowing ? 'm' : distanceUnit})`, rowing ? round(meters, 0) : round(distanceOf(meters), 2)],
      [`Average speed (${speedUnit})`, duration > 0 && meters != null ? round(speedOf(meters / duration), 1) : ''],
      ...(rowing && meters ? [['Average pace (/500 m)', pace(500 / (meters / duration))]] : []),
      ['Average heart rate (bpm)', round(mean(heartRates), 0)],
      ['Max heart rate (bpm)', heartRates.length ? Math.max(...heartRates) : ''],
      [rowing ? 'Average stroke rate (spm)' : 'Average cadence (rpm)', round(mean(rates), 0)],
      ['Average power, estimated (W)', round(mean(powers), 0)],
      ['Calories (kcal)', o.kcal],
      ['Fat burned, estimated (g)', round(o.fatG, 1)],
      ['Carbs burned, estimated (g)', round(o.carbG, 1)],
      ['Training Effect', o.trainingEffect == null ? '' : o.trainingEffect],
      ['Training load (TRIMP)', round(o.trimp, 0)],
      ['Aerobic decoupling (%)', round(o.decoupling, 1)],
      ['Heart rate recovery, 60 s (bpm)', o.recovery == null ? '' : -o.recovery],
      ...[1, 2, 3, 4, 5].map((z) => [`Time in zone ${z}`, clock(o.zoneSeconds[z])]),
    ];

    const header = [
      'Time of day', 'Elapsed', 'Heart rate (bpm)', 'HR zone',
      `Speed (${speedUnit})`,
      ...(rowing ? ['Pace (/500 m)', 'Stroke rate (spm)', 'Strokes', 'Distance (m)'] : ['Cadence (rpm)', `Distance (${distanceUnit})`]),
      'Power, estimated (W)', 'Calories (kcal)', 'Fat burned, estimated (g)', 'Carbs burned, estimated (g)',
    ];

    const lines = summary.map(row);
    lines.push('', row(header));
    for (const p of points) {
      const at = new Date(start.getTime() + (p.t - t0) * 1000);
      lines.push(row([
        at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }),
        clock(p.t - t0),
        p.hr,
        p.zone || '',
        round(speedOf(p.speed), 1),
        ...(rowing
          ? [p.speed > 0.2 ? pace(500 / p.speed) : '', round(p.rate, 0), p.strokes, round(p.distance, 0)]
          : [round(p.rate, 0), round(distanceOf(p.distance), 3)]),
        round(p.power, 0),
        p.kcal,
        round(p.fatG, 2),
        round(p.carbG, 2),
      ]));
    }

    const stamp = start.toLocaleString('en-US', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit',
    });
    const [date, time] = stamp.split(', ');
    const [month, day, year] = date.split('/');
    const fileName = `LiveLink ${rowing ? 'Row' : 'Bike'} ${year}-${month}-${day} ${time.replace(':', '.')}.csv`;
    return { fileName, text: `${lines.join('\n')}\n` };
  }

  global.Export = { build };
})(window);
