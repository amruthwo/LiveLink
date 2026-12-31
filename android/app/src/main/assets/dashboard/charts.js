// Small canvas charts sharing one time axis. Two measures never share a y-scale:
// each gets its own strip, stacked so their timelines line up.
(function (global) {
  'use strict';

  const PAD = { left: 30, right: 8, top: 4, bottom: 4 };

  function fit(canvas) {
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
    if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    return { ctx, width, height };
  }

  function css(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  // Averages into one value per pixel column, so long sessions stay crisp.
  function bucket(points, field, startT, endT, columns) {
    const sums = new Array(columns).fill(0);
    const counts = new Array(columns).fill(0);
    const span = Math.max(1, endT - startT);
    for (const p of points) {
      const v = p[field];
      if (v == null || p.t < startT) continue;
      const c = Math.min(columns - 1, Math.floor((p.t - startT) / span * columns));
      sums[c] += v;
      counts[c] += 1;
    }
    return sums.map((s, i) => (counts[i] ? s / counts[i] : null));
  }

  function niceRange(values, floor, minSpan) {
    const present = values.filter((v) => v != null);
    if (!present.length) return null;
    let low = Math.min(...present);
    let high = Math.max(...present);
    if (high - low < minSpan) {
      const middle = (high + low) / 2;
      low = middle - minSpan / 2;
      high = middle + minSpan / 2;
    }
    const margin = (high - low) * 0.1;
    return [Math.max(floor, low - margin), high + margin];
  }

  function drawGrid(ctx, width, height, y, ticks, format) {
    ctx.strokeStyle = css('--grid');
    ctx.fillStyle = css('--ink-3');
    ctx.lineWidth = 1;
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const tick of ticks) {
      const py = Math.round(y(tick)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(PAD.left, py);
      ctx.lineTo(width - PAD.right, py);
      ctx.stroke();
      ctx.fillText(format(tick), PAD.left - 4, py);
    }
  }

  function drawCursor(ctx, height, cursorX) {
    if (cursorX == null) return;
    ctx.strokeStyle = css('--ink-2');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cursorX + 0.5, 0);
    ctx.lineTo(cursorX + 0.5, height);
    ctx.stroke();
  }

  function endDot(ctx, x, y, color) {
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fillStyle = css('--surface');
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }

  // Heart rate, colored by the zone each moment fell in.
  function heartRate(canvas, points, range, zones, cursorX) {
    const { ctx, width, height } = fit(canvas);
    const columns = Math.max(1, Math.floor(width - PAD.left - PAD.right));
    const values = bucket(points, 'hr', range[0], range[1], columns);
    const fixed = niceRange(values, 40, 30);
    if (!fixed) return;
    const [low, high] = fixed;
    const y = (v) => PAD.top + (1 - (v - low) / (high - low)) * (height - PAD.top - PAD.bottom);
    const x = (c) => PAD.left + c;

    const ticks = zones.filter((z) => z > low && z < high);
    drawGrid(ctx, width, height, y, ticks, (v) => String(v));

    const colorOf = (hr) => css(`--z${Math.max(1, Science.zoneOf(hr, zones))}`);
    ctx.globalAlpha = 0.16;
    let held = null;
    for (let c = 0; c < columns; c++) {
      if (values[c] != null) held = values[c];
      if (held == null || points[points.length - 1].t < range[0] + (c / columns) * (range[1] - range[0])) continue;
      ctx.fillStyle = colorOf(held);
      ctx.fillRect(x(c), y(held), 1, height - PAD.bottom - y(held));
    }
    ctx.globalAlpha = 1;

    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    let last = null;
    let lastC = null;
    for (let c = 0; c < columns; c++) {
      if (values[c] == null) continue;
      if (last != null) {
        ctx.strokeStyle = colorOf(values[c]);
        ctx.beginPath();
        ctx.moveTo(x(lastC), y(last));
        ctx.lineTo(x(c), y(values[c]));
        ctx.stroke();
      }
      last = values[c];
      lastC = c;
    }
    if (last != null) endDot(ctx, x(lastC), y(last), colorOf(last));
    drawCursor(ctx, height, cursorX);
  }

  function strip(canvas, points, field, range, options, cursorX) {
    const { ctx, width, height } = fit(canvas);
    const columns = Math.max(1, Math.floor(width - PAD.left - PAD.right));
    const values = bucket(points, field, range[0], range[1], columns);
    const fixed = niceRange(values, options.floor || 0, options.minSpan || 10);
    if (!fixed) return;
    const [low, high] = fixed;
    const y = (v) => PAD.top + (1 - (v - low) / (high - low)) * (height - PAD.top - PAD.bottom);
    const x = (c) => PAD.left + c;

    const middle = (low + high) / 2;
    drawGrid(ctx, width, height, y, [middle], options.format || ((v) => String(Math.round(v))));

    const color = css(options.color || '--line');
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    let started = false;
    let lastC = null;
    for (let c = 0; c < columns; c++) {
      if (values[c] == null) continue;
      if (started) ctx.lineTo(x(c), y(values[c]));
      else ctx.moveTo(x(c), y(values[c]));
      started = true;
      lastC = c;
    }
    ctx.stroke();
    if (lastC != null) endDot(ctx, x(lastC), y(values[lastC]), color);
    drawCursor(ctx, height, cursorX);
  }

  // Time-in-zone as a single stacked bar, with a surface gap between segments.
  function zoneBar(canvas, seconds) {
    const { ctx, width, height } = fit(canvas);
    const total = seconds.slice(1).reduce((a, b) => a + b, 0);
    if (!total) return;
    let x = 0;
    for (let z = 1; z < seconds.length; z++) {
      const w = seconds[z] / total * width;
      if (w < 0.5) continue;
      ctx.fillStyle = css(`--z${z}`);
      ctx.beginPath();
      ctx.roundRect(x, 0, Math.max(1, w - 2), height, 3);
      ctx.fill();
      x += w;
    }
  }

  global.Charts = { heartRate, strip, zoneBar, PAD };
})(window);
