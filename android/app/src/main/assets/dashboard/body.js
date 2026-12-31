// Drawings for HIIT: Garmin-style front/back muscle maps and a stick figure that
// animates an exercise from a handful of key poses.
(function (global) {
  'use strict';

  const SVG = 'http://www.w3.org/2000/svg';

  // Muscle shapes on a 120 x 240 figure, left side only; each is mirrored onto
  // the right. [cx, cy, rx, ry, rotation]
  const FRONT = {
    shoulders: [[35, 52, 7, 8, 0]],
    chest: [[49, 60, 10.5, 8.5, 0]],
    biceps: [[31, 75, 5, 12, 8]],
    forearms: [[26, 114, 4.5, 14, 5]],
    obliques: [[43, 92, 4.5, 13, 0]],
    adductors: [[53, 130, 4.5, 10, -12]],
    quads: [[45, 152, 8.5, 23, 3]],
    calves: [[45, 200, 4.5, 17, 0]],
  };
  const FRONT_CENTER = {
    abs: '<rect x="53" y="71" width="14" height="40" rx="5"/>',
  };
  const BACK = {
    shoulders: [[35, 52, 7, 8, 0]],
    triceps: [[30, 77, 5, 13, 8]],
    lats: [[46, 80, 8.5, 18, 10]],
    forearms: [[26, 114, 4.5, 14, 5]],
    glutes: [[50, 128, 10, 11, 0]],
    hamstrings: [[46, 160, 8, 22, 3]],
    calves: [[45, 200, 6.5, 17, 0]],
  };
  const BACK_CENTER = {
    traps: '<path d="M47 45 L73 45 L60 72 Z"/>',
    lowerback: '<ellipse cx="60" cy="104" rx="11" ry="9"/>',
  };

  // The body outline, drawn as thick rounded strokes so it stays smooth.
  function silhouette() {
    const limb = (x1, y1, x2, y2, w) => {
      const line = (a, b, c, d) => `<line x1="${a}" y1="${b}" x2="${c}" y2="${d}" stroke-width="${w}"/>`;
      return line(x1, y1, x2, y2) + line(120 - x1, y1, 120 - x2, y2);
    };
    return `<g class="body-outline" stroke-linecap="round">
      ${limb(36, 50, 29, 95, 13)}${limb(29, 95, 25, 134, 10)}
      ${limb(49, 120, 46, 176, 21)}${limb(46, 176, 45, 226, 13)}
      </g>
      <g class="body-outline-fill">
        <circle cx="60" cy="19" r="13"/>
        <rect x="54" y="30" width="12" height="12" rx="3"/>
        <path d="M37 44 Q60 37 83 44 L87 62 L82 120 Q60 130 38 120 L33 62 Z"/>
        <circle cx="24" cy="141" r="5"/><circle cx="96" cy="141" r="5"/>
        <ellipse cx="43" cy="233" rx="7" ry="4"/><ellipse cx="77" cy="233" rx="7" ry="4"/>
      </g>`;
  }

  function muscles(map, center, primary, secondary) {
    const tone = (key) => (primary.includes(key) ? 'primary' : (secondary.includes(key) ? 'secondary' : 'idle'));
    let out = '';
    for (const [key, shapes] of Object.entries(map)) {
      for (const [cx, cy, rx, ry, rot] of shapes) {
        for (const x of [cx, 120 - cx]) {
          const angle = x === cx ? rot : -rot;
          out += `<ellipse class="m-${tone(key)}" cx="${x}" cy="${cy}" rx="${rx}" ry="${ry}" transform="rotate(${angle} ${x} ${cy})"/>`;
        }
      }
    }
    for (const [key, shape] of Object.entries(center)) {
      out += shape.replace('<', `<g class="m-${tone(key)}"><`).replace(/\/>$/, '/></g>');
    }
    return out;
  }

  function muscleMap(primary = [], secondary = []) {
    const figure = (map, center, label) => `
      <figure class="muscle-figure">
        <svg viewBox="0 0 120 240" aria-hidden="true">${silhouette()}${muscles(map, center, primary, secondary)}</svg>
        <figcaption>${label}</figcaption>
      </figure>`;
    return `<div class="muscle-map">${figure(FRONT, FRONT_CENTER, 'Front')}${figure(BACK, BACK_CENTER, 'Back')}</div>`;
  }

  // Key poses on a 100 x 100 stage with the floor at y = 94. Points are head,
  // neck, pelvis, then left/right elbow and hand, then left/right knee and foot.
  // Front-view and side-view poses share the same skeleton.
  const P = (head, neck, pelvis, lE, lH, rE, rH, lK, lF, rK, rF) => ({ head, neck, pelvis, lE, lH, rE, rH, lK, lF, rK, rF });
  const POSES = {
    stand: P([50, 16], [50, 26], [50, 54], [43, 40], [41, 54], [57, 40], [59, 54], [46, 74], [45, 94], [54, 74], [55, 94]),
    armsUp: P([50, 16], [50, 26], [50, 54], [43, 14], [41, 3], [57, 14], [59, 3], [46, 74], [45, 94], [54, 74], [55, 94]),
    jackOpen: P([50, 16], [50, 26], [50, 54], [38, 16], [30, 6], [62, 16], [70, 6], [40, 73], [33, 93], [60, 73], [67, 93]),
    flyOpen: P([50, 16], [50, 26], [50, 54], [37, 27], [24, 27], [63, 27], [76, 27], [40, 73], [33, 93], [60, 73], [67, 93]),
    squat: P([50, 31], [50, 41], [50, 65], [43, 51], [47, 45], [57, 51], [53, 45], [40, 75], [42, 94], [60, 75], [58, 94]),
    sumo: P([50, 34], [50, 44], [50, 68], [43, 54], [47, 48], [57, 54], [53, 48], [35, 77], [33, 94], [65, 77], [67, 94]),
    squatLow: P([50, 41], [50, 51], [50, 73], [44, 70], [44, 89], [56, 70], [56, 89], [39, 80], [42, 94], [61, 80], [58, 94]),
    kneeL: P([50, 16], [50, 26], [50, 54], [43, 42], [44, 54], [57, 36], [57, 26], [45, 54], [46, 68], [54, 74], [55, 94]),
    kneeR: P([50, 16], [50, 26], [50, 54], [43, 36], [43, 26], [57, 42], [56, 54], [46, 74], [45, 94], [55, 54], [54, 68]),
    kickL: P([50, 16], [50, 26], [50, 54], [43, 40], [44, 30], [57, 40], [58, 52], [46, 74], [47, 60], [54, 74], [55, 94]),
    kickR: P([50, 16], [50, 26], [50, 54], [43, 40], [42, 52], [57, 40], [56, 30], [46, 74], [45, 94], [54, 74], [53, 60]),
    side: P([50, 16], [50, 26], [50, 54], [52, 40], [54, 52], [48, 40], [46, 52], [51, 74], [51, 94], [49, 74], [49, 94]),
    frontKickL: P([48, 16], [48, 26], [48, 54], [56, 38], [64, 44], [42, 38], [36, 46], [62, 50], [78, 46], [48, 74], [48, 94]),
    frontKickR: P([48, 16], [48, 26], [48, 54], [42, 38], [36, 46], [56, 38], [64, 44], [48, 74], [48, 94], [62, 50], [78, 46]),
    lunge: P([50, 24], [50, 34], [50, 62], [56, 48], [52, 58], [44, 48], [48, 58], [66, 74], [66, 94], [42, 86], [30, 92]),
    lungeSwap: P([50, 24], [50, 34], [50, 62], [56, 48], [52, 58], [44, 48], [48, 58], [42, 86], [30, 92], [66, 74], [66, 94]),
    sideLungeL: P([40, 26], [40, 36], [40, 62], [34, 48], [40, 56], [46, 48], [41, 56], [30, 76], [30, 94], [56, 78], [70, 94]),
    sideLungeR: P([60, 26], [60, 36], [60, 62], [54, 48], [59, 56], [66, 48], [60, 56], [44, 78], [30, 94], [70, 76], [70, 94]),
    curtsyL: P([50, 22], [50, 32], [50, 60], [43, 46], [46, 58], [57, 46], [54, 58], [44, 76], [44, 94], [48, 82], [36, 92]),
    curtsyR: P([50, 22], [50, 32], [50, 60], [43, 46], [46, 58], [57, 46], [54, 58], [52, 82], [64, 92], [56, 76], [56, 94]),
    toeTouch: P([64, 80], [60, 70], [50, 52], [60, 82], [58, 92], [58, 82], [56, 92], [50, 74], [50, 94], [49, 74], [49, 94]),
    plank: P([82, 58], [74, 62], [46, 68], [74, 77], [74, 92], [72, 77], [72, 92], [30, 78], [14, 90], [30, 79], [15, 91]),
    plankDown: P([84, 76], [76, 80], [46, 83], [67, 80], [74, 92], [65, 80], [72, 92], [30, 87], [14, 92], [30, 88], [15, 92]),
    forearmPlank: P([82, 72], [74, 76], [46, 78], [72, 92], [84, 92], [70, 92], [82, 92], [30, 84], [14, 92], [30, 85], [15, 92]),
    plankWide: P([82, 58], [74, 62], [46, 68], [74, 77], [74, 92], [72, 77], [72, 92], [30, 74], [12, 84], [30, 82], [14, 94]),
    pike: P([74, 74], [68, 66], [50, 44], [72, 80], [76, 92], [70, 80], [74, 92], [39, 68], [28, 92], [40, 68], [29, 92]),
    climbL: P([82, 58], [74, 62], [46, 68], [74, 77], [74, 92], [72, 77], [72, 92], [60, 78], [50, 88], [30, 79], [15, 91]),
    climbR: P([82, 58], [74, 62], [46, 68], [74, 77], [74, 92], [72, 77], [72, 92], [30, 78], [14, 90], [60, 78], [50, 88]),
    lieBack: P([18, 86], [26, 86], [52, 88], [16, 84], [8, 84], [17, 85], [9, 85], [70, 88], [88, 88], [70, 89], [88, 89]),
    sitReach: P([66, 58], [60, 66], [48, 88], [70, 74], [84, 84], [68, 75], [82, 85], [68, 90], [86, 90], [68, 91], [86, 91]),
    vUp: P([36, 58], [40, 66], [52, 88], [52, 62], [66, 56], [50, 63], [64, 57], [64, 70], [70, 54], [70, 89], [88, 89]),
    twistL: P([50, 50], [50, 60], [50, 86], [42, 66], [34, 74], [46, 68], [36, 76], [38, 72], [30, 86], [62, 72], [70, 86]),
    twistR: P([50, 50], [50, 60], [50, 86], [54, 68], [64, 76], [58, 66], [66, 74], [38, 72], [30, 86], [62, 72], [70, 86]),
    dipUp: P([40, 54], [38, 64], [54, 78], [34, 76], [30, 92], [32, 77], [28, 92], [66, 70], [72, 92], [70, 74], [88, 64]),
    dipDown: P([40, 62], [38, 72], [54, 86], [30, 80], [30, 92], [28, 81], [28, 92], [66, 74], [72, 92], [66, 75], [72, 93]),
  };

  const ease = (x) => 0.5 - Math.cos(Math.PI * x) / 2;
  const mix = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];

  // A frame is a pose name, optionally "name+up" to show it airborne.
  function poseAt(frame) {
    const [name, flag] = frame.split('+');
    const pose = POSES[name] || POSES.stand;
    if (flag !== 'up') return pose;
    const out = {};
    for (const [k, v] of Object.entries(pose)) out[k] = [v[0], v[1] - 9];
    return out;
  }

  // Animates a figure through an exercise's frames until stopped.
  class Figure {
    constructor(host) {
      host.innerHTML = `<svg class="figure" viewBox="0 0 100 100" aria-hidden="true">
        <line class="floor" x1="6" y1="95" x2="94" y2="95"/>
        <g class="far"><polyline data-limb="rArm"/><polyline data-limb="rLeg"/></g>
        <g class="near"><line data-limb="spine"/><polyline data-limb="lArm"/><polyline data-limb="lLeg"/><circle data-limb="head" r="6"/></g>
      </svg>`;
      this.parts = {};
      host.querySelectorAll('[data-limb]').forEach((el) => { this.parts[el.dataset.limb] = el; });
      this.frames = ['stand'];
      this.seconds = 1;
      this.raf = null;
      this.start = 0;
    }

    play(frames, secondsPerFrame) {
      this.frames = frames && frames.length ? frames : ['stand'];
      this.seconds = secondsPerFrame || 0.8;
      this.start = performance.now();
      if (!this.raf) this.raf = requestAnimationFrame((t) => this.tick(t));
    }

    still(frame) {
      this.stop();
      this.draw(poseAt(frame || 'stand'));
    }

    stop() {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = null;
    }

    tick(now) {
      // The first frame's timestamp can predate start, so clamp to zero.
      const position = Math.max(0, (now - this.start) / 1000) / this.seconds;
      const i = Math.floor(position) % this.frames.length;
      const a = poseAt(this.frames[i]);
      const b = poseAt(this.frames[(i + 1) % this.frames.length]);
      const f = ease(Math.min(1, (position % 1) * 1.6));
      const pose = {};
      for (const k of Object.keys(a)) pose[k] = mix(a[k], b[k], f);
      this.draw(pose);
      this.raf = requestAnimationFrame((t) => this.tick(t));
    }

    draw(p) {
      const pts = (...list) => list.map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join(' ');
      this.parts.lArm.setAttribute('points', pts(p.neck, p.lE, p.lH));
      this.parts.rArm.setAttribute('points', pts(p.neck, p.rE, p.rH));
      this.parts.lLeg.setAttribute('points', pts(p.pelvis, p.lK, p.lF));
      this.parts.rLeg.setAttribute('points', pts(p.pelvis, p.rK, p.rF));
      const spine = this.parts.spine;
      spine.setAttribute('x1', p.neck[0]);
      spine.setAttribute('y1', p.neck[1]);
      spine.setAttribute('x2', p.pelvis[0]);
      spine.setAttribute('y2', p.pelvis[1]);
      this.parts.head.setAttribute('cx', p.head[0]);
      this.parts.head.setAttribute('cy', p.head[1]);
    }
  }

  // Shows an exercise: the Workout Guide drawings (art/<slug>/frame-N.svg,
  // CC BY-SA 4.0) cycled as an animation when the exercise has them, otherwise
  // the stick figure.
  const ART_SEQUENCE = [1, 2, 3, 2];
  const ART_MIN_SECONDS = 0.45;

  class Art {
    constructor(host) {
      host.innerHTML = '<img class="art" alt="" hidden><div class="art-figure"></div>';
      this.img = host.querySelector('img');
      this.figureHost = host.querySelector('.art-figure');
      this.figure = new Figure(this.figureHost);
      this.timer = null;
    }

    static src(slug, frame) {
      return `art/${slug}/frame-${frame}.svg`;
    }

    show(ex, animate) {
      this.stop();
      const useArt = !!ex.art;
      this.img.hidden = !useArt;
      this.figureHost.hidden = useArt;
      if (!useArt) {
        if (animate) this.figure.play(ex.frames, ex.pace);
        else this.figure.still(ex.frames[0]);
        return;
      }
      // Preload so frames swap without flicker.
      ART_SEQUENCE.forEach((f) => { new Image().src = Art.src(ex.art, f); });
      let i = 0;
      this.img.src = Art.src(ex.art, ART_SEQUENCE[0]);
      if (!animate) return;
      const seconds = Math.max(ART_MIN_SECONDS, ex.pace * 1.2);
      this.timer = setInterval(() => {
        i = (i + 1) % ART_SEQUENCE.length;
        this.img.src = Art.src(ex.art, ART_SEQUENCE[i]);
      }, seconds * 1000);
    }

    stop() {
      clearInterval(this.timer);
      this.timer = null;
      this.figure.stop();
    }
  }

  global.Body = { muscleMap, Figure, Art, POSES, SVG };
})(window);
