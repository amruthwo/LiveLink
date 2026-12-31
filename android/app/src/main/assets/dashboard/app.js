// The LiveLink app: home tabs (Today, History, Progress, Workouts), the live and
// saved-workout dashboard, the HIIT player, settings and celebrations. The live
// workout always records into its own session whatever is on screen, and back
// steps toward Today before leaving the app.
(function () {
  'use strict';

  // Field order matches buildPacket() in the watch's LiveLinkField.mc.
  const F = {
    SEQ: 1, TIMER_MS: 2, TIMER_STATE: 3, HR: 4, CADENCE: 5, SPEED: 6, DISTANCE: 7, KCAL: 8,
    ROWER_STATE: 12, RATE_HALVES: 15, STROKES: 16, ROWER_DISTANCE: 17, ROWER_POWER: 19,
    SPORT: 23, ENERGY: 24, TRAINING_EFFECT: 25,
    STEP_ROUTINE: 26, STEP_INDEX: 27, STEP_HASH: 28,
  };
  const PROFILE_PACKET = 200;
  const TIMER_ON = 3;
  const TIMER_OFF = 0;
  const ROWER_STREAMING = 4;
  const SPORTS = { 1: 'cycling', 2: 'rowing', 3: 'training' };
  const LOG_SPORT = { cycling: 'bike', rowing: 'row', training: 'hiit' };
  const SPORT_NAME = { bike: 'Bike', row: 'Row', hiit: 'HIIT' };
  const TITLES = { cycling: 'Bike Indoor', rowing: 'Row Indoor', training: 'HIIT' };
  const TAB_TITLES = { today: 'Today', history: 'History', progress: 'Progress', workouts: 'Workouts' };
  const LINK_STALE_MS = 4000;
  const RENDER_EVERY_MS = 250;
  const UNDO_MS = 5000;
  const SWIPE_FRACTION = 0.3;
  const MILES = 1609.344;
  const LB_PER_KG = 2.20462;
  // A HIIT session on the phone is matched to a watch workout that overlaps it;
  // one left unmatched this long is logged on its own.
  const PENDING_HIIT_MS = 6 * 3600000;
  const RING_LENGTH = 2 * Math.PI * 42;
  const COUNT_LENGTH = 2 * Math.PI * 44;

  const PEP_TALKS = [
    'Your future self called. They said thanks in advance.',
    'The couch will still be there in 30 minutes. It’s very patient.',
    'Sweat is just your fat crying. Let it out.',
    'You don’t have to go fast. You just have to go.',
    'Every stroke counts. Literally — the rower is counting.',
    'Legs: “why?” Heart: “because.”',
    'Zone 2 called. It misses you.',
    'Today’s forecast: 100% chance of feeling great afterwards.',
    'Nobody ever finished a workout and wished they hadn’t.',
    'Your watch is ready. Your phone is ready. Are your legs ready?',
    'Fun fact: the bike can’t pedal itself. Yet.',
    'Carbs are just future watts. Go spend some.',
    'Your heart is a muscle. Time for its favorite exercise.',
    'Motivation is temporary. Training Effect is forever. Well, for a few days.',
    'You’ve already done the hardest part: opening the app.',
    'Plot twist: you’re the one doing the workout today.',
    'Mitochondria don’t build themselves. Well, they do, but only if you move.',
    'Somewhere, a fat cell is nervous.',
    'Be the reason your heart rate graph looks dramatic.',
    'Stationary bike: going nowhere, getting somewhere.',
    'Row, row, row your boat. Gently is optional.',
    'Burpees: because nothing says “I love myself” like suffering on purpose.',
    'Your streak flame is getting cold. Feed it.',
    'Hydrate. Elevate. Pedal like it’s your job.',
    'The best workout is the one you actually start.',
    'Ten minutes is a workout. So is ninety. Pick a number and go.',
  ];

  const $ = (id) => document.getElementById(id);
  const num = (v) => (v == null || v < 0 ? null : v);
  const native = () => window.LiveLink || null;

  let profile = {};
  let live = null;
  let shown = null;
  // 'home', 'live', 'review', 'replay', 'routine', 'player' or 'settings'.
  let screen = 'home';
  let tab = 'today';
  let reviewItem = null;
  let reviewPackets = null;
  let lastLiveMs = 0;
  let lastRenderMs = 0;
  let rowerLive = false;
  let replayTimer = null;
  let cursorFrac = null;
  let pendingDelete = null;
  let state = Progress.defaultState();
  let routine = null;
  let player = null;
  let figure = null;
  let dialogAction = null;

  // Storage

  function loadState() {
    let json = '';
    try {
      json = native() ? native().loadProgress() : (localStorage.getItem('progress') || '');
    } catch (e) {
      json = '';
    }
    state = Progress.load(json);
  }

  function saveState() {
    const json = JSON.stringify(state);
    try {
      if (native()) native().saveProgress(json);
      else localStorage.setItem('progress', json);
    } catch (e) {
      // Progress is rebuilt from workout files, so a failed save loses little.
    }
  }

  function backupNow() {
    if (native()) native().backupNow();
  }

  function storedScale(sport) {
    try {
      return parseFloat(localStorage.getItem(`powerScale.${sport}`)) || null;
    } catch (e) {
      return null;
    }
  }

  function saveScale(session) {
    try {
      localStorage.setItem(`powerScale.${session.sport}`, String(session.powerScale));
    } catch (e) {
      // Only costs a slightly slower power calibration next session.
    }
  }

  // Packets

  function parseProfile(p) {
    const weight = num(p[3]);
    const zones = p.slice(9).filter((z) => z > 0);
    return {
      ...(weight ? { weightKg: weight / 1000 } : {}),
      female: p[6] === 0,
      statute: p[8] === 1,
      ...(num(p[7]) ? { restHr: p[7] } : {}),
      ...(zones.length === 6 ? { zones, maxHr: zones[5] } : {}),
    };
  }

  function sampleOf(p) {
    const halves = num(p[F.RATE_HALVES]);
    const speed = num(p[F.SPEED]);
    const energy = num(p[F.ENERGY]);
    const effect = num(p[F.TRAINING_EFFECT]);
    return {
      t: p[F.TIMER_MS] / 1000,
      running: p[F.TIMER_STATE] === TIMER_ON,
      hr: num(p[F.HR]) || null,
      cadence: num(p[F.CADENCE]),
      speed: speed != null ? speed / 100 : null,
      distance: num(p[F.DISTANCE]),
      kcal: num(p[F.KCAL]),
      strokeRate: halves != null ? halves / 2 : null,
      strokes: num(p[F.STROKES]),
      rowerDistance: num(p[F.ROWER_DISTANCE]),
      rowerPower: num(p[F.ROWER_POWER]),
      energyRate: energy ? energy / 100 : null,
      trainingEffect: effect ? effect / 10 : null,
    };
  }

  // Applies one packet to a session, creating it when a workout starts. Shared
  // by live data, saved workouts and replays so all three behave the same.
  function apply(target, p, profileNow, scaleFor) {
    if (p[0] === PROFILE_PACKET) {
      if (target) target.profile = { ...target.profile, ...profileNow };
      return target;
    }
    const running = p[F.TIMER_STATE] === TIMER_ON;
    let session = target;
    if (running && (!session || session.finished || p[F.TIMER_MS] / 1000 < session.t - 5)) {
      const sport = SPORTS[p[F.SPORT]] || 'training';
      session = new Science.Session(sport, profileNow, scaleFor ? scaleFor(sport) : null);
    }
    if (!session) return null;
    if (p[F.TIMER_STATE] === TIMER_OFF) {
      session.finished = true;
      return session;
    }
    session.push(sampleOf(p));
    return session;
  }

  function buildSession(packets) {
    let localProfile = { ...profile };
    let session = null;
    for (const p of packets) {
      if (p[0] === PROFILE_PACKET) localProfile = { ...localProfile, ...parseProfile(p) };
      session = apply(session, p, localProfile);
    }
    if (session) session.finished = true;
    return session;
  }

  function onProfilePacket(p) {
    profile = { ...profile, ...parseProfile(p) };
    const now = Date.now();
    let changed = false;
    if (profile.weightKg) changed = Progress.logDaily(state.weights, now, Math.round(profile.weightKg * 10) / 10) || changed;
    if (profile.restHr) changed = Progress.logDaily(state.restingHr, now, profile.restHr) || changed;
    if (profile.statute != null && state.settings.statute !== profile.statute) {
      state.settings.statute = profile.statute;
      changed = true;
    }
    if (changed) saveState();
  }

  // Live packets from the watch, through the Android app.
  function onLivePacket(p) {
    lastLiveMs = Date.now();
    if (p[0] === PROFILE_PACKET) {
      onProfilePacket(p);
      apply(live, p, profile);
      return;
    }
    rowerLive = p[F.ROWER_STATE] === ROWER_STREAMING;
    const wasFinished = !live || live.finished;
    const before = live;
    live = apply(live, p, profile, storedScale);
    if (!live) return;

    if (live !== before) {
      // A new workout takes over the screen, unless a HIIT routine is waiting
      // or running -- that screen shows the watch's heart rate itself.
      stopReplay();
      if (screen !== 'player' && !(live.sport === 'training' && watchWorkout(p))) show('live');
    }
    if (live !== before) rideCue = { idx: -1, warned: -1, startT: 0 };
    if (live.sport === 'training') followWatch(p);
    else if (live.sport === 'cycling') rideCues(p);
    if (!wasFinished && live.finished) {
      saveScale(live);
      if (player && watchMode) endPlayerFromWatch();
      // The phone closes the workout file on this same packet, so it's ready.
      setTimeout(() => celebrateNew(screen === 'live' || screen === 'home'), 300);
    }

    const now = Date.now();
    if (now - lastRenderMs >= RENDER_EVERY_MS) {
      lastRenderMs = now;
      if (screen === 'home' && tab === 'today') renderLiveCard();
      else if (screen === 'live') render();
    }
  }

  // Ride plans (plans.js): spoken knob cues for the step the watch is on, so they
  // reach the earbuds. The TV shows the same steps.
  // Route plans end each step by distance (metres), the others by time.
  let rideCue = { idx: -1, warned: -1, startT: 0, startD: 0 };
  function turnWords(d, k) {
    if (d === 1) return 'a quarter turn up';
    if (d > 1) return `${d} quarter turns up`;
    if (d === -1) return 'a quarter turn down';
    return `down to knob ${k}`;
  }
  function rideCues(p) {
    const plan = window.RIDE_PLANS && window.RIDE_PLANS[num(p[F.STEP_ROUTINE])];
    const i = num(p[F.STEP_INDEX]);
    if (!plan || p[F.TIMER_STATE] !== TIMER_ON || i == null || i < 0 || i >= plan.steps.length) return;
    const t = p[F.TIMER_MS] / 1000, st = plan.steps[i], nx = plan.steps[i + 1];
    const d = num(p[F.DISTANCE]) ?? 0, speed = Math.max(3, (num(p[F.SPEED]) ?? 0) / 100);
    if (i !== rideCue.idx) {
      const prev = plan.steps[rideCue.idx];
      const planned = plan.steps.slice(0, i).reduce((acc, s) => acc + s.seconds, 0);
      rideCue.startT = prev ? t : Math.min(t, planned);
      const plannedM = plan.steps.slice(0, i).reduce((acc, s) => acc + (s.meters || 0), 0);
      rideCue.startD = prev ? d : Math.min(d, plannedM);
      if (!prev) say(`${plan.name}. Knob ${st.knob}: fully off, then ${st.knob} quarter turns.`);
      else say(`${st.knob !== prev.knob ? turnWords(st.knob - prev.knob, st.knob) + ', ' : ''}knob ${st.knob}.`);
      rideCue.idx = i;
      rideCue.warned = -1;
    }
    const left = st.meters ? (st.meters - (d - rideCue.startD)) / speed : st.seconds - (t - rideCue.startT);
    if (nx && nx.knob !== st.knob && left <= 11 && left > 4 && rideCue.warned !== i) {
      rideCue.warned = i;
      const ahead = nx.grade != null && Math.abs(nx.grade) >= 2 ? ` ${nx.grade > 0 ? 'Climbing' : 'Descending'} at ${Math.abs(Math.round(nx.grade))} percent.` : '';
      say(`In 10 seconds, ${turnWords(nx.knob - st.knob, nx.knob)}.${ahead}`);
    }
  }

  function liveInProgress() {
    return live && !live.finished;
  }

  // HIIT led by the watch. 'sync': the phone keeps time but starts and pauses
  // with the watch. 'follow': the watch is running a LiveLink workout file and
  // the phone shows whichever step the watch is on.

  let watchMode = null;
  let stepIndex = -1;
  let stepStartTimerMs = 0;

  function watchWorkout(p) {
    return num(p[F.STEP_ROUTINE]) != null || num(p[F.STEP_HASH]) != null;
  }

  function followWatch(p) {
    const running = p[F.TIMER_STATE] === TIMER_ON;
    if (running && watchWorkout(p)) {
      const code = num(p[F.STEP_ROUTINE]);
      const target = Hiit.ROUTINES.find((r) => r.code === code) || routine || Hiit.ROUTINES[0];
      if (!player || player.routine !== target || watchMode !== 'follow') {
        if (player) player.stop();
        routine = target;
        stepIndex = -1;
        preparePlayer();
        watchMode = 'follow';
      }
      const index = Hiit.locate(routine, num(p[F.STEP_INDEX]) ?? -1, num(p[F.STEP_HASH]) ?? -1, Math.max(1, player.index));
      if (index < 0) return;
      if (index !== stepIndex) {
        stepIndex = index;
        stepStartTimerMs = p[F.TIMER_MS];
      }
      const elapsed = (p[F.TIMER_MS] - stepStartTimerMs) / 1000;
      if (!player.timer) {
        beginPlayer('follow', index);
      } else {
        player.follow(index, elapsed);
      }
    } else if (running && player && !player.timer && screen === 'player') {
      // Plain HIIT activity: the watch's Start is the cue, so skip get ready.
      beginPlayer('sync', 1);
    }
    if (player && player.timer && watchMode) setPlayerPaused(!running && !live.finished);
  }

  function endPlayerFromWatch() {
    const atEnd = player.index === player.list.length - 1;
    if (atEnd) {
      player.finishAtEnd();
    } else {
      player.stop();
      onFinish(player.result());
    }
  }

  // Progress: turning finished workouts into log entries

  function overlaps(entry, result) {
    const end = entry.startMs + entry.seconds * 1000;
    return result.startMs <= end + 120000 && entry.startMs <= result.endMs + 120000;
  }

  // Adds any saved workout the log hasn't seen. Returns what's new, with the
  // trophies it unlocked, for the celebration screen.
  function syncLog() {
    if (!native()) return { added: [], trophies: [] };
    const items = JSON.parse(native().listWorkouts());
    const added = [];
    for (const item of items) {
      if (state.log[item.id]) {
        state.log[item.id].starred = !!item.starred;
        continue;
      }
      const session = buildSession(parseWorkout(native().readWorkout(item.id)));
      if (!session) continue;
      const entry = Progress.summarize(session, item.id, item.startMs, item.sport);
      entry.starred = !!item.starred;
      if (state.pendingHiit && overlaps(entry, state.pendingHiit)) {
        entry.hiit = state.pendingHiit;
        state.pendingHiit = null;
      }
      state.log[item.id] = entry;
      added.push(entry);
    }
    if (state.pendingHiit && Date.now() - state.pendingHiit.endMs > PENDING_HIIT_MS) {
      const entry = Progress.summarizeHiitOnly(state.pendingHiit, profile.weightKg);
      state.log[entry.id] = entry;
      state.pendingHiit = null;
      added.push(entry);
    }
    const trophies = Progress.awardTrophies(state, Date.now());
    if (added.length || trophies.length) {
      saveState();
      backupNow();
    }
    return { added, trophies };
  }

  function celebrateNew(showIt) {
    const xpBefore = Progress.totals(state).xp;
    const { added, trophies } = syncLog();
    if (!added.length) {
      if (screen === 'home') renderTab();
      return;
    }
    if (showIt) celebrate(added[added.length - 1], xpBefore, trophies);
    else if (screen === 'home') renderTab();
  }

  // Navigation

  function show(next) {
    screen = next;
    const views = ['tab-today', 'tab-history', 'tab-progress', 'tab-workouts', 'dash', 'routine', 'player', 'settings'];
    const visible = next === 'home' ? `tab-${tab}`
      : next === 'live' || next === 'review' || next === 'replay' ? 'dash'
        : next;
    for (const id of views) $(id).hidden = id !== visible;

    const onHome = next === 'home';
    $('navbar').hidden = !onHome;
    document.body.classList.toggle('no-nav', !onHome);
    $('navBack').hidden = onHome;
    $('settingsBtn').hidden = !onHome;
    $('shareBtn').hidden = !(next === 'review' || next === 'replay');
    $('links').hidden = !(onHome || next === 'live' || next === 'player');
    document.querySelectorAll('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.tab === tab));
    if (native()) native().setCanGoBack(!(onHome && tab === 'today'));
    setFab(null);

    if (onHome) {
      shown = null;
      set('title', TAB_TITLES[tab]);
      $('rowerLink').hidden = true;
      renderTab();
    } else if (next === 'settings') {
      set('title', 'Settings');
      renderSettings();
    } else if (next === 'routine') {
      set('title', routine.name);
      renderRoutine();
      setFab('Start', '#i-play', startPlayer);
    } else if (next === 'player') {
      set('title', routine.name);
    } else {
      shown = next === 'live' ? live : shown;
      set('title', next === 'review' && reviewItem
        ? `${SPORT_NAME[reviewItem.sport] || 'Workout'} · ${shortDate(reviewItem.startMs)}`
        : TITLES[shown.sport]);
      $('rowerLink').hidden = shown.sport !== 'rowing';
      if (next === 'review') setFab('Replay', '#i-play', () => play(reviewPackets, Math.max(10, reviewPackets.length / 60)));
      layoutDash(shown.sport);
      render();
    }
    window.scrollTo(0, 0);
  }

  function setTab(next) {
    tab = next;
    show('home');
  }

  function goHome() {
    stopReplay();
    reviewItem = null;
    reviewPackets = null;
    show('home');
  }

  function back() {
    if (!$('dialog').hidden) return closeDialog();
    if (!$('daySheet').hidden) return closeDaySheet();
    if (!$('celebrate').hidden) return closeCelebrate();
    if (screen === 'player') return confirmEndPlayer();
    if (screen === 'routine') return setTab('workouts');
    if (screen !== 'home') return goHome();
    if (tab === 'progress' && progressSub !== 'overview') return setProgressSub('overview');
    if (tab !== 'today') return setTab('today');
    return null;
  }

  let fabAction = null;
  function setFab(label, icon, action) {
    fabAction = action;
    $('fab').hidden = !label;
    if (!label) return;
    set('fabLabel', label);
    $('fabIcon').setAttribute('href', icon);
  }

  // Small helpers

  function clock(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor(s / 60) % 60;
    const pad = (v) => String(v).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
  }

  const fixed = (v, digits) => (v == null || !Number.isFinite(v) ? '--' : v.toFixed(digits));

  function set(id, text) {
    const el = $(id);
    if (el.textContent !== text) el.textContent = text;
  }

  function html(id, markup) {
    const el = $(id);
    if (el.dataset.html !== markup) {
      el.innerHTML = markup;
      el.dataset.html = markup;
    }
  }

  const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function statute() {
    if (profile.statute != null) return profile.statute;
    return state.settings.statute !== false;
  }

  function shortDate(ms) {
    return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function distanceText(entry) {
    if (!entry.meters) return null;
    if (entry.sport === 'row') return `${Math.round(entry.meters)} m`;
    return statute() ? `${(entry.meters / MILES).toFixed(1)} mi` : `${(entry.meters / 1000).toFixed(1)} km`;
  }

  function entryTitle(entry) {
    const kind = Progress.kindOf(entry);
    const name = kind === 'strength' || kind === 'stretch' ? entry.hiit.routineName
      : (entry.hiit ? `HIIT · ${entry.hiit.routineName}` : (SPORT_NAME[entry.sport] || 'Workout'));
    return `${name} · ${shortDate(entry.startMs)}`;
  }

  function entryLine(entry) {
    return [
      clock(entry.seconds),
      distanceText(entry),
      entry.avgHr ? `${entry.avgHr} bpm` : null,
      entry.kcal ? `${entry.kcal} kcal${entry.kcalEstimated ? ' est' : ''}` : null,
    ].filter(Boolean).join(' · ');
  }

  // Dashboard

  // HIIT and other training sessions have no machine, so the speed, power and
  // cadence slots show effort and fuel instead.
  function layoutDash(sport) {
    const machine = sport === 'cycling' || sport === 'rowing';
    $('powerBlock').hidden = !machine;
    $('rateBlock').hidden = !machine;
    set('rateChartLabel', sport === 'rowing' ? 'Stroke rate' : 'Cadence');
  }

  function tileSpecs(o, useStatute) {
    const est = true;
    if (o.sport === 'training') {
      const z = o.zoneSeconds;
      const active = Math.round((z[2] + z[3]) / 60 + (z[4] + z[5]) / 30);
      return [
        { label: 'Calories', value: o.kcal == null ? '--' : String(o.kcal), unit: 'kcal', sub: o.kcalMin != null ? `${Math.round(o.kcalMin * 60)} kcal/h` : '' },
        { label: 'Active minutes', value: String(active), unit: 'min', sub: 'Z4–5 count 2×' },
        { label: 'VO₂', est, value: fixed(o.vo2, 1), unit: 'ml/kg/min', sub: o.mets != null ? `${o.mets.toFixed(1)} METs` : '' },
        { label: 'Fat burned', est, value: fixed(o.fatG, 1), unit: 'g', sub: o.fatRate != null ? `${Math.round(o.fatRate)} g/h now` : '' },
        { label: 'Carbs burned', est, value: fixed(o.carbG, 1), unit: 'g', sub: o.carbRate != null ? `${Math.round(o.carbRate)} g/h now` : '' },
        { label: 'Training Effect', value: fixed(o.trainingEffect, 1), unit: '/ 5', sub: `load ${Math.round(o.trimp)}` },
      ];
    }
    const rowing = o.sport === 'rowing';
    const speed = o.speed == null ? null : (useStatute ? o.speed * 2.23694 : o.speed * 3.6);
    return [
      {
        label: 'Speed',
        value: fixed(speed, 1),
        unit: useStatute ? 'mph' : 'km/h',
        sub: rowing ? (o.speed > 0.2 ? `${clock(500 / o.speed)} /500 m` : '-- /500 m') : (o.development != null ? `${o.development.toFixed(1)} m per rev` : ''),
      },
      {
        label: rowing ? 'Stroke rate' : 'Cadence',
        value: o.rate == null ? '--' : String(Math.round(o.rate)),
        unit: rowing ? 'spm' : 'rpm',
        sub: rowing
          ? (o.distancePerStroke != null ? `${o.distancePerStroke.toFixed(1)} m per stroke` : '')
          : (o.cadenceSteadiness != null ? `${Math.round(o.cadenceSteadiness)}% steady` : ''),
      },
      rowing
        ? { label: 'Distance', value: o.distance == null ? '--' : String(Math.round(o.distance)), unit: 'm', sub: o.distance != null ? `${(o.distance / MILES).toFixed(2)} mi` : '' }
        : { label: 'Distance', value: fixed(o.distance == null ? null : o.distance / (useStatute ? MILES : 1000), 2), unit: useStatute ? 'mi' : 'km', sub: '' },
      { label: 'Power', est, value: o.power == null ? '--' : String(Math.round(o.power)), unit: 'W', sub: o.efficiency != null && !rowing ? `${o.efficiency.toFixed(2)} W per bpm` : '' },
      { label: 'Calories', value: o.kcal == null ? '--' : String(o.kcal), unit: 'kcal', sub: o.kcalMin != null ? `${Math.round(o.kcalMin * 60)} kcal/h` : '' },
      { label: 'VO₂', est, value: fixed(o.vo2, 1), unit: 'ml/kg/min', sub: o.mets != null ? `${o.mets.toFixed(1)} METs` : '' },
    ];
  }

  function renderTiles(o, useStatute) {
    const markup = tileSpecs(o, useStatute).map((t) => `<div class="tile"><div class="label">${t.label}${t.est ? ' <em>est</em>' : ''}</div><div class="value"><span>${t.value}</span><small>${t.unit}</small></div><div class="sub">${t.sub || ' '}</div></div>`).join('');
    html('tiles', markup);
  }

  function renderHero(o) {
    set('hr', o.hr == null ? '--' : String(o.hr));
    set('elapsed', clock(o.t));
    const chip = $('zoneChip');
    set('zoneChip', o.zone ? `Zone ${o.zone}` : 'Below zones');
    chip.style.background = o.zone ? `var(--z${o.zone})` : 'var(--grid)';
    chip.style.color = o.zone ? '#000' : 'var(--ink-1)';

    const arrow = o.hrSlope == null ? '' : (o.hrSlope > 1.5 ? ' ↑' : (o.hrSlope < -1.5 ? ' ↓' : ' →'));
    set('hrDetail', o.percentMax == null ? '--' : `${Math.round(o.percentMax)}% max${arrow}`);

    const zones = shown.profile.zones;
    let left = 0;
    if (o.hr != null) {
      const z = Math.max(1, Math.min(5, o.zone || 1));
      const span = zones[z] - zones[z - 1];
      left = Math.max(0, Math.min(1, (z - 1 + (o.hr - zones[z - 1]) / span) / 5));
    }
    $('rulerMark').style.left = `${left * 100}%`;
  }

  function renderCharts(o) {
    const points = shown.points;
    const start = points.length ? points[0].t : 0;
    const end = Math.max(start + 60, o.t);
    const range = [start, end];
    const zones = shown.profile.zones;
    const width = $('hrChart').clientWidth;
    const plot = width - Charts.PAD.left - Charts.PAD.right;
    const cursorX = cursorFrac == null ? null : Charts.PAD.left + cursorFrac * plot;

    Charts.heartRate($('hrChart'), points, range, zones, cursorX);
    if (!$('powerBlock').hidden) Charts.strip($('powerChart'), points, 'power', range, { floor: 0, minSpan: 40 }, cursorX);
    if (!$('rateBlock').hidden) Charts.strip($('rateChart'), points, 'rate', range, { floor: 0, minSpan: 10 }, cursorX);
    set('axisStart', clock(start));
    set('axisEnd', clock(end));

    const at = cursorFrac == null ? points[points.length - 1]
      : points[Math.min(points.length - 1, Math.max(0, Math.floor(cursorFrac * points.length)))];
    const when = cursorFrac == null ? '' : `${clock(at ? at.t : 0)}  `;
    set('hrRead', at && at.hr != null ? `${when}${at.hr} bpm` : '');
    set('powerRead', at && at.power != null ? `${when}${Math.round(at.power)} W` : '');
    set('rateRead', at && at.rate != null ? `${when}${Math.round(at.rate)} ${o.sport === 'rowing' ? 'spm' : 'rpm'}` : '');
  }

  function renderZones(o) {
    Charts.zoneBar($('zoneChart'), o.zoneSeconds);
    let markup = '';
    for (let z = 1; z <= 5; z++) {
      markup += `<div class="zone-item"><i style="background:var(--z${z})"></i>Z${z}<b>${clock(o.zoneSeconds[z])}</b></div>`;
    }
    html('zoneLegend', markup);
  }

  function renderFuel(o) {
    set('fatG', fixed(o.fatG, 1));
    set('carbG', fixed(o.carbG, 1));
    set('fatRate', o.fatRate != null ? `${Math.round(o.fatRate)} g/h now` : '');
    set('carbRate', o.carbRate != null ? `${Math.round(o.carbRate)} g/h now` : '');
    set('fuelNow', o.fatShare != null ? `${Math.round(o.fatShare * 100)}% fat now` : '');
    const fatKcal = o.fatG * 9;
    const total = fatKcal + o.carbG * 4 || 1;
    $('fatBar').style.width = `${fatKcal / total * 100}%`;
    $('carbBar').style.width = `${(1 - fatKcal / total) * 100}%`;
  }

  function renderLab(o) {
    const rowing = o.sport === 'rowing';
    const machine = o.sport !== 'training';
    const items = [];
    if (machine) {
      items.push(
        rowing
          ? ['Aerobic efficiency', fixed(o.efficiency, 2), 'm/beat', 'Distance per heartbeat. Rising fitness lifts this over weeks.']
          : ['Aerobic efficiency', fixed(o.efficiency, 2), 'W/bpm', 'Power per heartbeat. Rising fitness lifts this over weeks.'],
        ['Decoupling', o.decoupling == null ? '--' : o.decoupling.toFixed(1), '%', o.decoupling == null ? 'Needs 10 minutes. Under 5% shows solid aerobic base.' : 'Heart rate drift against output. Under 5% is solid.'],
      );
    }
    items.push(
      ['Training load', Math.round(o.trimp).toString(), 'TRIMP', 'Time weighted by how hard your heart worked.'],
      ['Training Effect', fixed(o.trainingEffect, 1), '/ 5', o.trainingEffect == null ? 'Garmin’s aerobic score. Not in sessions recorded before this version.' : 'Garmin’s aerobic score for this session.'],
    );
    if (rowing) {
      items.push(
        ['Work per stroke', o.workPerStroke == null ? '--' : String(Math.round(o.workPerStroke)), 'J', 'Energy put into each stroke. Longer, stronger strokes raise it.'],
        ['Heart cost', fixed(o.beatsPerStroke, 1), 'beats/stroke', 'Lower at the same pace means better economy.'],
      );
    } else if (machine) {
      items.push(
        ['Gear development', fixed(o.development, 1), 'm/rev', 'Distance per pedal turn. Tracks your resistance.'],
        ['Heart cost', o.beatsPerKm == null ? '--' : String(Math.round(o.beatsPerKm)), 'beats/km', 'Lower at the same speed means better economy.'],
      );
    }
    items.push(['HR recovery', o.recovery == null ? '--' : `-${o.recovery}`, 'bpm', o.recovering ? 'Measuring now. Stay stopped.' : (o.recovery == null ? 'Stop for a full minute after working to measure the drop.' : 'Drop in the first minute after you stopped.')]);
    items.push(['Metabolic rate', o.kcalMin == null ? '--' : o.kcalMin.toFixed(1), 'kcal/min', 'Garmin’s live energy estimate.']);
    html('lab', items.map(([name, value, unit, note]) => `<div class="lab-item"><div class="label">${name}</div><div class="lab-value">${value}<small>${unit}</small></div><p>${note}</p></div>`).join(''));
  }

  function renderLinks() {
    const everLinked = lastLiveMs > 0;
    const linked = Date.now() - lastLiveMs < LINK_STALE_MS;
    $('watchDot').className = `dot ${linked ? 'on' : (everLinked ? 'wait' : '')}`;
    set('watchLabel', everLinked && !linked ? 'Watch lost' : 'Watch');
    $('rowerDot').className = `dot ${linked && rowerLive ? 'on' : 'wait'}`;
  }

  function render() {
    renderLinks();
    if (!shown || !shown.points.length) return;
    const o = shown.snapshot();
    renderHero(o);
    renderTiles(o, statute());
    set('insightTitle', o.insight.title);
    set('insightText', o.insight.text);
    renderCharts(o);
    renderZones(o);
    renderFuel(o);
    renderLab(o);
  }

  // Today

  function renderTab() {
    renderLinks();
    if (tab === 'today') renderToday();
    else if (tab === 'history') renderHistory();
    else if (tab === 'progress') renderProgress();
    else renderWorkouts();
    if (tab === 'today') setFab('Quick HIIT', '#i-play', () => openRoutine('express'));
  }

  function renderLiveCard() {
    const active = liveInProgress();
    $('liveCard').hidden = !active;
    if (!active) return;
    const p = live.points[live.points.length - 1] || {};
    set('liveTitle', `${TITLES[live.sport]} in progress`);
    set('liveDetail', `${clock(live.t)}${p.hr ? ` · ${p.hr} bpm` : ''}`);
  }

  // Today and Progress each show the level card; Progress's ids start with p.
  function renderLevel(prefix) {
    const id = (name) => (prefix ? `${prefix}${name}` : name.charAt(0).toLowerCase() + name.slice(1));
    const totals = Progress.totals(state);
    const level = Progress.levelOf(totals.xp);
    set(id('LevelName'), `Level ${level.level} · ${level.title}`);
    set(id('LevelXp'), `${level.into} / ${level.need} XP`);
    $(id('XpFill')).style.width = `${level.into / level.need * 100}%`;
    return totals;
  }

  function renderToday() {
    renderLiveCard();
    const now = Date.now();
    const streak = Progress.streak(state, now);
    const fraction = Math.min(1, streak.thisWeek / streak.goal);
    const arc = $('weekArc');
    arc.style.strokeDasharray = `${RING_LENGTH}`;
    arc.style.strokeDashoffset = `${RING_LENGTH * (1 - fraction)}`;
    set('weekMinutes', String(streak.thisWeek));
    set('weekGoal', `of ${streak.goal} min`);
    set('streakWeeks', String(streak.weeks));
    set('streakLabel', streak.weeks === 1 ? 'week streak' : 'week streak');
    set('freezes', streak.freezes ? `${'❄️'.repeat(streak.freezes)} streak freeze${streak.freezes > 1 ? 's' : ''}` : '');
    const daysLeft = 7 - ((new Date(now).getDay() + 6) % 7);
    set('weekNote', streak.metThisWeek
      ? 'Goal met this week! \u{1F389}'
      : `${streak.goal - streak.thisWeek} min to go · ${daysLeft} day${daysLeft > 1 ? 's' : ''} left`);

    renderLevel('');
    renderNextTrophy();

    const last = Progress.entries(state).pop();
    const lastBox = $('lastWorkout');
    lastBox.textContent = '';
    if (last) lastBox.append(workoutCard(last));
    else lastBox.innerHTML = '<p class="empty">No workouts yet. The first one is the hardest — and earns a trophy.</p>';
  }

  function renderNextTrophy() {
    const next = Progress.trophyList(state, Date.now())
      .filter((t) => !t.earnedMs && t.progress)
      .sort((a, b) => b.progress[0] / b.progress[1] - a.progress[0] / a.progress[1])[0];
    $('nextTrophy').hidden = !next;
    if (!next) return;
    const [have, need] = next.progress;
    html('nextTrophy', `<span class="t-icon">${next.icon}</span><span style="flex:1"><b>Next trophy: ${escape(next.name)}</b><span class="muted">${escape(next.desc)} ${Math.floor(have)} / ${need}</span><div class="mini-bar"><i style="width:${Math.min(100, have / need * 100)}%"></i></div></span>`);
  }

  function workoutCard(entry) {
    const card = document.createElement('button');
    card.className = 'workout-card';
    card.innerHTML = `<span class="xp-tag">+${Progress.xpOf(entry)} XP</span><b>${escape(entryTitle(entry))}${entry.starred ? ' <span class="star">★</span>' : ''}</b><span>${escape(entryLine(entry))}</span>`;
    card.addEventListener('click', () => openEntry(entry));
    return card;
  }

  // History

  function renderHistory() {
    const items = Progress.entries(state).reverse()
      .filter((entry) => !pendingDelete || entry.id !== pendingDelete.entry.id);
    $('historyEmpty').hidden = items.length > 0;
    $('swipeHint').hidden = items.length === 0;
    const list = $('history');
    list.textContent = '';
    for (const entry of items) list.append(historyRow(entry));
  }

  function historyRow(entry) {
    const wrap = document.createElement('div');
    wrap.className = 'swipe';
    const bg = document.createElement('div');
    bg.className = 'swipe-bg';
    bg.innerHTML = `<span class="star-side">${entry.starred ? 'Unstar' : 'Star'}</span><span class="delete-side">Delete</span>`;
    const row = workoutCard(entry);
    row.classList.add('history-item');
    wrap.append(bg, row);
    attachSwipe(wrap, row, entry);
    return wrap;
  }

  // Left deletes (with undo), right toggles the star. A horizontal drag that
  // doesn't pass the threshold snaps back, and any drag cancels the tap.
  function attachSwipe(wrap, row, entry) {
    let startX = null;
    let startY = null;
    let dx = 0;
    let dragging = false;
    let moved = false;

    row.addEventListener('pointerdown', (e) => {
      startX = e.clientX;
      startY = e.clientY;
      dx = 0;
      dragging = false;
      moved = false;
      wrap.classList.remove('settling');
    });
    row.addEventListener('pointermove', (e) => {
      if (startX == null) return;
      const x = e.clientX - startX;
      const y = e.clientY - startY;
      if (!dragging && Math.abs(x) > 10 && Math.abs(x) > Math.abs(y)) {
        dragging = true;
        row.setPointerCapture(e.pointerId);
      }
      if (!dragging) return;
      moved = true;
      dx = x;
      row.style.transform = `translateX(${dx}px)`;
      wrap.classList.toggle('to-star', dx > 0);
      wrap.classList.toggle('to-delete', dx < 0);
    });
    const finish = () => {
      if (startX == null) return;
      startX = null;
      if (!dragging) return;
      dragging = false;
      const limit = wrap.clientWidth * SWIPE_FRACTION;
      wrap.classList.add('settling');
      if (dx < -limit) {
        row.style.transform = `translateX(${-wrap.clientWidth}px)`;
        deleteWithUndo(wrap, entry);
      } else {
        row.style.transform = 'translateX(0)';
        if (dx > limit) {
          entry.starred = !entry.starred;
          if (native()) native().setStarred(entry.id, entry.starred);
          saveState();
          setTimeout(renderHistory, 200);
        }
      }
    };
    row.addEventListener('pointerup', finish);
    row.addEventListener('pointercancel', finish);
    row.addEventListener('click', (e) => {
      if (moved) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);
  }

  function deleteWithUndo(wrap, entry) {
    commitDelete();
    wrap.style.maxHeight = `${wrap.offsetHeight}px`;
    requestAnimationFrame(() => wrap.classList.add('gone'));
    const timer = setTimeout(commitDelete, UNDO_MS);
    pendingDelete = { entry, timer };
    snackbar('Workout deleted', undoDelete);
  }

  function commitDelete() {
    if (!pendingDelete) return;
    clearTimeout(pendingDelete.timer);
    const { entry } = pendingDelete;
    if (native()) native().deleteWorkout(entry.id);
    delete state.log[entry.id];
    saveState();
    backupNow();
    pendingDelete = null;
    $('snackbar').hidden = true;
  }

  function undoDelete() {
    if (!pendingDelete) return;
    clearTimeout(pendingDelete.timer);
    pendingDelete = null;
    $('snackbar').hidden = true;
    renderHistory();
  }

  let snackTimer = null;
  function snackbar(text, undo) {
    set('snackText', text);
    $('snackUndo').hidden = !undo;
    $('snackbar').hidden = false;
    clearTimeout(snackTimer);
    if (!undo) snackTimer = setTimeout(() => { $('snackbar').hidden = true; }, 3500);
  }

  // Progress

  function renderProgress() {
    const now = Date.now();
    const totals = renderLevel('p');
    const useStatute = statute();
    const miles = totals.bikeMeters / MILES;
    html('totals', [
      [totals.workouts, 'workouts'],
      [Math.round(totals.minutes / 60 * 10) / 10, 'hours'],
      [totals.kcal.toLocaleString(), 'kcal'],
      [useStatute ? miles.toFixed(1) : (totals.bikeMeters / 1000).toFixed(1), useStatute ? 'miles ridden' : 'km ridden'],
      [(totals.rowMeters / 1000).toFixed(1), 'km rowed'],
      [Math.round(totals.fatG), 'g fat burned'],
    ].map(([v, l]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join(''));

    renderYear(now);
    const streak = Progress.streak(state, now);
    set('bestStreak', `Best streak ${streak.best} wk`);
    renderWeekBars(streak.goal, now);
    renderTrophies(now);
    renderRecords();
    renderWeight(useStatute);
    renderRestingHr();
  }


  // Year calendar: twelve month grids, each day lit by how much was done. The
  // brightness and saturation follow the chosen metric on a square-root scale,
  // capped at the 95th-percentile day. Weeks that met the goal get a bar.

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const HEAT = {
    kcal: { hue: 8, floor: 300, unit: 'kcal', label: 'Calories' },
    activeMin: { hue: 145, floor: 30, unit: 'active min', label: 'Active minutes' },
    xp: { hue: 198, floor: 40, unit: 'XP', label: 'XP' },
  };
  let shownYear = null;
  let yearAnimated = false;

  function heatColor(hue, t) {
    if (t <= 0) return '';
    // Brighter days also drift warmer (calories glow from ember to gold).
    const k = Math.sqrt(Math.min(1, t));
    return `hsl(${Math.round(hue + 22 * k)} ${Math.round(30 + 65 * k)}% ${Math.round(15 + 47 * k)}%)`;
  }

  function yearRange(now) {
    const list = Progress.entries(state);
    const thisYear = new Date(now).getFullYear();
    const first = list.length ? new Date(list[0].startMs).getFullYear() : thisYear;
    // In December, next year is one tap away so it can be looked forward to.
    const last = new Date(now).getMonth() === 11 ? thisYear + 1 : thisYear;
    return [Math.min(first, thisYear), last];
  }

  function renderYear(now) {
    const [firstYear, lastYear] = yearRange(now);
    const thisYear = new Date(now).getFullYear();
    if (shownYear == null || shownYear < firstYear || shownYear > lastYear) shownYear = thisYear;
    const metric = HEAT[state.settings.heatMetric] ? state.settings.heatMetric : 'kcal';
    const heat = HEAT[metric];
    const data = Progress.yearDays(state, shownYear, now);
    const sum = data.summary;

    set('yearLabel', String(shownYear));
    set('yearTag', shownYear > thisYear ? 'Fresh start' : shownYear === thisYear ? 'This year' : '');
    $('yearPrev').disabled = shownYear <= firstYear;
    $('yearNext').disabled = shownYear >= lastYear;
    for (const b of $('yearMetric').children) b.classList.toggle('on', b.dataset.metric === metric);

    const pct = Math.min(1, sum.activeMin / sum.yearGoal);
    const ring = $('yearRingFill');
    const circumference = 2 * Math.PI * 27;
    ring.style.strokeDasharray = `${circumference}`;
    ring.style.strokeDashoffset = `${circumference}`;
    requestAnimationFrame(() => requestAnimationFrame(() => { ring.style.strokeDashoffset = `${circumference * (1 - pct)}`; }));
    set('yearRingPct', `${Math.round(pct * 100)}%`);
    html('yearStats', [
      [sum.workouts, 'workouts'],
      [sum.activeDays, 'active days'],
      [sum.kcal.toLocaleString(), 'kcal'],
      [`${sum.goalWeeks}`, 'goal weeks'],
      [`${sum.bestWeek}`, 'best week, min'],
      [`${sum.longestRun}`, sum.longestRun === 1 ? 'day in a row' : 'days in a row'],
    ].map(([v, l]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join(''));

    const cap = Progress.heatCap(data.days.map((d) => d[metric]), heat.floor);
    const newest = data.days.filter((d) => d.entries.length).pop();
    let index = 0;
    const months = MONTHS.map((name, m) => {
      const days = data.days.filter((d) => d.month === m);
      const lead = days[0].weekday;
      const cells = [];
      for (let i = 0; i < lead; i++) cells.push('<i class="day pad"></i>');
      for (const d of days) {
        const color = heatColor(heat.hue, d[metric] / cap);
        const cls = ['day'];
        if (d.entries.length) cls.push('lit');
        if (d.future) cls.push('future');
        if (d.today) cls.push('today');
        if (newest && d.ms === newest.ms) cls.push('newest');
        const delay = yearAnimated ? '' : `animation-delay:${Math.round(index++ * 1.6)}ms;`;
        cells.push(`<i class="${cls.join(' ')}" data-ms="${d.ms}" style="${color ? `background:${color};color:${color};` : ''}${delay}"></i>`);
      }
      // A marker per week row: goal met, or saved by a freeze.
      const rows = Math.ceil((lead + days.length) / 7);
      const marks = [];
      for (let r = 0; r < rows; r++) {
        const first = days[Math.max(0, r * 7 - lead)];
        const kind = first.goalWeek ? 'goal' : first.frozenWeek ? 'frozen' : '';
        marks.push(`<i class="wk ${kind}"></i>`);
      }
      return `<div class="month${new Date(now).getFullYear() === shownYear && new Date(now).getMonth() === m ? ' current' : ''}"><span class="month-name">${name}</span><div class="month-body"><div class="wk-col">${marks.join('')}</div><div class="days">${cells.join('')}</div></div></div>`;
    });
    const grid = $('yearGrid');
    grid.classList.toggle('animate', !yearAnimated);
    grid.innerHTML = months.join('');
    yearAnimated = true;
    html('yearScale', [0.08, 0.25, 0.5, 0.75, 1].map((t) => `<i style="background:${heatColor(heat.hue, t)}"></i>`).join(''));
  }

  function openDaySheet(ms) {
    const data = Progress.yearDays(state, new Date(ms).getFullYear(), Date.now());
    const day = data.days.find((d) => d.ms === ms);
    if (!day) return;
    set('daySheetTitle', new Date(ms).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }));
    set('daySheetLine', day.entries.length
      ? `${Math.round(day.kcal).toLocaleString()} kcal · ${day.activeMin} active min · +${day.xp} XP`
      : day.future ? 'Still to come.' : 'Rest day.');
    const list = $('daySheetList');
    list.textContent = '';
    for (const entry of day.entries) {
      const card = workoutCard(entry);
      card.addEventListener('click', closeDaySheet);
      list.append(card);
    }
    $('daySheet').hidden = false;
  }

  function closeDaySheet() {
    $('daySheet').hidden = true;
  }

  $('yearGrid').addEventListener('click', (e) => {
    const cell = e.target.closest('.day[data-ms]');
    if (cell) openDaySheet(Number(cell.dataset.ms));
  });
  $('yearPrev').addEventListener('click', () => { shownYear -= 1; renderYear(Date.now()); });
  $('yearNext').addEventListener('click', () => { shownYear += 1; renderYear(Date.now()); });
  $('yearMetric').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-metric]');
    if (!b) return;
    state.settings.heatMetric = b.dataset.metric;
    saveState();
    renderYear(Date.now());
  });
  $('daySheet').addEventListener('click', (e) => { if (e.target === $('daySheet')) closeDaySheet(); });

  // Progress has two sub-tabs so the page doesn't run on forever.
  let progressSub = 'overview';
  function setProgressSub(next) {
    progressSub = next;
    for (const b of $('progressTabs').children) b.classList.toggle('on', b.dataset.sub === next);
    $('progress-overview').hidden = next !== 'overview';
    $('progress-trophies').hidden = next !== 'trophies';
    if (next === 'trophies') $('progress-trophies').classList.add('entering');
    window.scrollTo(0, 0);
    if (next === 'overview') renderProgress();
  }
  $('progressTabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-sub]');
    if (b && b.dataset.sub !== progressSub) setProgressSub(b.dataset.sub);
  });

  function renderWeekBars(goal, now) {
    const weeks = Progress.weeks(state, now).slice(-12);
    const top = Math.max(goal * 1.25, ...weeks.map((w) => w.minutes)) || 1;
    const current = Progress.weekStart(now);
    let markup = weeks.map((w) => {
      const d = new Date(w.start);
      return `<div class="bar-col"><div class="bar${w.minutes >= goal ? ' met' : ''}${w.start === current ? ' now' : ''}" style="height:${w.minutes / top * 92}%" title="${w.minutes} min"></div><span class="bar-label">${d.getMonth() + 1}/${d.getDate()}</span></div>`;
    }).join('');
    markup += `<div class="goal-line" style="bottom:calc(${goal / top * 92}% + 14px)"><span>${goal}</span></div>`;
    html('weekBars', markup);
  }

  function renderTrophies(now) {
    const list = Progress.trophyList(state, now);
    const earned = list.filter((t) => t.earnedMs).length;
    set('trophyCount', `${earned} of ${list.length}`);
    set('trophyBadge', `${earned}/${list.length}`);
    html('trophies', list.map((t) => {
      const bar = !t.earnedMs && t.progress
        ? `<div class="mini-bar"><i style="width:${Math.min(100, t.progress[0] / t.progress[1] * 100)}%"></i></div>` : '';
      return `<div class="trophy${t.earnedMs ? '' : ' locked'}"><span class="t-icon">${t.icon}</span><b>${escape(t.name)}</b><span>${escape(t.desc)}</span>${bar}</div>`;
    }).join(''));
  }

  function renderRecords() {
    const list = Progress.records(state).filter((r) => r.best);
    html('records', list.length ? list.map((r) => {
      const value = r.pace ? clock(r.best.value) : r.best.value.toFixed(r.digits || 0);
      return `<div class="record"><b>${value}<small>${r.unit}</small></b><span>${escape(r.name)} · ${new Date(r.best.startMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span></div>`;
    }).join('') : '<p class="empty">Records appear after your first workout.</p>');
  }

  function renderWeight(useStatute) {
    const unit = useStatute ? 'lb' : 'kg';
    const factor = useStatute ? LB_PER_KG : 1;
    const trend = Progress.smoothed(state.weights);
    if (!trend.length) {
      set('weightNow', '');
      set('weightNote', 'Your weight is read from your Garmin profile each time the watch connects. Update it in Garmin Connect whenever you weigh in.');
      Charts.strip($('weightChart'), [], 'v', [0, 1], {});
      return;
    }
    const last = trend[trend.length - 1];
    set('weightNow', `${(last.trend * factor).toFixed(1)} ${unit} trend`);
    const monthAgo = trend.filter((p) => p.t <= last.t - 30 * 86400000).pop();
    set('weightNote', monthAgo
      ? `${((last.trend - monthAgo.trend) * factor >= 0 ? '+' : '')}${((last.trend - monthAgo.trend) * factor).toFixed(1)} ${unit} over 30 days. The trend smooths out daily water swings, so the line moves slowly on purpose.`
      : 'The trend smooths out daily water swings, so the line moves slowly on purpose. Update your weight in Garmin Connect when you weigh in.');
    const points = trend.map((p) => ({ t: p.t / 86400000, v: p.trend * factor }));
    const span = [points[0].t, Math.max(points[0].t + 14, points[points.length - 1].t)];
    Charts.strip($('weightChart'), points, 'v', span, { floor: 0, minSpan: 4, format: (v) => v.toFixed(0) }, null);
  }

  function renderRestingHr() {
    const list = state.restingHr;
    if (!list.length) {
      set('restNow', '');
      Charts.strip($('restChart'), [], 'v', [0, 1], {});
      return;
    }
    set('restNow', `${list[list.length - 1].v} bpm`);
    const points = list.map((p) => ({ t: p.t / 86400000, v: p.v }));
    Charts.strip($('restChart'), points, 'v', [points[0].t, Math.max(points[0].t + 14, points[points.length - 1].t)], { floor: 30, minSpan: 10 }, null);
  }

  // Workouts and routines

  function renderWorkouts() {
    const box = $('routines');
    if (box.dataset.ready) return;
    box.dataset.ready = '1';
    for (const r of Hiit.ROUTINES) {
      const s = Hiit.summary(r);
      const card = document.createElement('section');
      card.className = 'card routine-card';
      const meta = r.kind === 'stretch' ? `${s.intervals} stretches · ${r.work} s holds` : `${s.intervals} intervals · ${r.work}s on / ${r.rest}s off`;
      card.innerHTML = `<div><h3>${escape(r.name)}</h3><span class="muted">${Math.round(s.seconds / 60)} min · ${meta}</span><p class="note">${escape(r.blurb)}</p><div class="button-row"><button class="filled" data-start="${r.id}">Start</button><button class="tonal" data-open="${r.id}">Details</button></div></div>${Body.muscleMap(s.primary, s.secondary)}`;
      box.append(card);
    }
    box.addEventListener('click', (e) => {
      const start = e.target.closest('[data-start]');
      const open = e.target.closest('[data-open]');
      if (start) {
        routine = Hiit.ROUTINES.find((r) => r.id === start.dataset.start);
        startPlayer();
      } else if (open) {
        openRoutine(open.dataset.open);
      }
    });
  }

  function openRoutine(id) {
    routine = Hiit.ROUTINES.find((r) => r.id === id);
    show('routine');
  }

  function renderRoutine() {
    const s = Hiit.summary(routine);
    set('routineBlurb', `${routine.blurb} About ${Math.round(s.seconds / 60)} minutes.`);
    html('routineMap', `${Body.muscleMap(s.primary, s.secondary)}<div class="map-legend"><span><i style="background:var(--z5)"></i>Primary</span><span><i style="background:var(--fat)"></i>Secondary</span><span><i style="background:var(--idle-muscle)"></i>Untargeted</span></div>`);
    const list = $('routineList');
    list.textContent = '';
    const groups = [['Warm-up', routine.warmup, routine.warmupSeconds]];
    if (!routine.warmup.length) groups.shift();
    routine.blocks.forEach((b, i) => groups.push([routine.kind === 'stretch' ? 'Stretches' : `${routine.blockLabel || 'Block'} ${i + 1}`, b, routine.work]));
    for (const [name, moves, seconds] of groups) {
      const head = document.createElement('div');
      head.className = 'phase-group label';
      head.textContent = `${name} · ${moves.length} moves`;
      list.append(head);
      for (const id of moves) {
        const ex = Hiit.EXERCISES[id];
        const row = document.createElement('div');
        row.className = 'ex-row';
        const art = document.createElement('div');
        row.append(art);
        new Body.Art(art).show(ex, false);
        const text = document.createElement('div');
        text.innerHTML = `<b>${escape(ex.name)}</b><br><span>${escape(ex.cue)}</span>`;
        const time = document.createElement('span');
        time.textContent = `${seconds}s`;
        row.append(text, time);
        list.append(row);
      }
    }
  }

  // HIIT player

  let audio = null;
  function beep(freq, seconds, volume = 0.25) {
    if (!state.settings.beeps) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = freq;
      osc.type = 'sine';
      gain.gain.setValueAtTime(volume, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + seconds);
      osc.connect(gain).connect(audio.destination);
      osc.start();
      osc.stop(audio.currentTime + seconds);
    } catch (e) {
      // No audio is better than a crashed workout.
    }
  }

  function say(text) {
    if (!state.settings.voice) return;
    if (native()) native().speak(text);
    else if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
    }
  }

  const PHASE_LABEL = { ready: 'Get ready', warmup: 'Warm-up', work: 'Work', rest: 'Rest', break: 'Break' };

  // Start in the app: begins at once if the watch's HIIT activity is already
  // running, otherwise waits for the watch (or "Start without the watch").
  function startPlayer() {
    beep(1, 0.01, 0.001);
    preparePlayer();
    if (liveInProgress() && live.sport === 'training') beginPlayer('sync', 1);
  }

  function preparePlayer() {
    if (player) player.stop();
    watchMode = null;
    show('player');
    figure = figure || new Body.Art($('playerFigure'));
    figure.stop();
    player = new Hiit.Player(routine, { onPhase, onTick, onSecond, onFinish });
    $('waitCard').hidden = false;
    $('playerBody').hidden = true;
  }

  function beginPlayer(mode, index) {
    watchMode = mode;
    $('waitCard').hidden = true;
    $('playerBody').hidden = false;
    $('playerControls').hidden = !!mode;
    $('watchNote').hidden = !mode;
    set('watchNote', mode === 'follow'
      ? 'Following your watch workout. Pause and skip on the watch.'
      : 'Started with your watch. Pause the watch to pause here.');
    player.start(index);
    // Joining a watch workout partway: the watch already did the earlier moves.
    if (mode === 'follow') player.creditBefore(index);
    $('pauseIcon').setAttribute('href', '#i-pause');
  }

  function setPlayerPaused(paused) {
    if ((player.pausedLeft != null) === paused) return;
    togglePause();
  }

  function showExercise(phase, animate) {
    figure.show(Hiit.EXERCISES[phase.ex], animate);
  }

  function onPhase(phase, next, p) {
    const ex = Hiit.EXERCISES[phase.ex];
    const main = $('player');
    main.className = `view player ${phase.kind}`;
    const chip = $('phaseChip');
    chip.className = `phase-chip ${phase.kind}`;
    const stretching = p.routine.kind === 'stretch';
    set('phaseChip', phase.label || (stretching && phase.kind === 'work' ? 'Hold' : PHASE_LABEL[phase.kind]));
    const workIndex = p.list.slice(0, p.index + 1).filter((q) => q.kind === 'work').length;
    const left = p.total - workIndex;
    const unit = stretching ? 'stretch' : 'interval';
    set('intervalCount', phase.kind === 'work' ? `${stretching ? 'Stretch' : 'Interval'} ${workIndex} of ${p.total}` : (phase.kind === 'warmup' ? 'Warm-up' : `${left} ${unit}${left === 1 ? '' : (stretching ? 'es' : 's')} left`));

    const upcoming = phase.kind === 'rest' || phase.kind === 'break' || phase.kind === 'ready';
    set('exName', upcoming ? `Next: ${ex.name}` : ex.name);
    set('exCue', ex.cue);
    const after = next && next.kind === 'rest' ? p.list[p.index + 2] : next;
    $('exNext').innerHTML = after && after.ex && !upcoming ? `Then <b>${escape(Hiit.EXERCISES[after.ex].name)}</b>` : '';
    html('playerMap', Body.muscleMap(ex.primary, ex.secondary));
    showExercise(phase, !upcoming);

    if (phase.kind === 'work') {
      beep(1320, 0.45);
      say('Go!');
    } else if (phase.kind === 'warmup') {
      beep(990, 0.3);
      say(ex.name);
    } else if (phase.kind === 'rest') {
      beep(660, 0.3);
      say(`Rest. Next, ${ex.name}.`);
    } else if (phase.kind === 'break') {
      beep(660, 0.3);
      say(`${phase.label}. Grab some water. Next, ${ex.name}.`);
    } else {
      say(`Get ready. First up, ${ex.name}.`);
    }
  }

  function onSecond(whole, phase) {
    if (whole >= 1 && whole <= 3) beep(880, 0.12, 0.2);
    if (phase.kind === 'work' && whole === Math.floor(phase.seconds / 2) && phase.seconds >= 30) say('Halfway');
  }

  function onTick(left, phase, p) {
    set('countText', String(Math.ceil(left)));
    const arc = $('countArc');
    arc.style.strokeDasharray = `${COUNT_LENGTH}`;
    arc.style.strokeDashoffset = `${COUNT_LENGTH * (1 - left / phase.seconds)}`;
    const done = p.list.slice(0, p.index).reduce((a, q) => a + q.seconds, 0) + (phase.seconds - left);
    const total = p.list.reduce((a, q) => a + q.seconds, 0);
    $('overallFill').style.width = `${done / total * 100}%`;

    const latest = live && !live.finished ? live.points[live.points.length - 1] : null;
    const pill = $('playerHr');
    pill.hidden = !(latest && latest.hr);
    if (latest && latest.hr) {
      const zone = Science.zoneOf(latest.hr, live.profile.zones);
      set('playerHr', `♥ ${latest.hr}${zone ? ` · Z${zone}` : ''}`);
      pill.style.color = zone ? `var(--z${zone})` : 'var(--ink-1)';
    }
  }

  function onFinish(result) {
    figure.stop();
    say('Workout complete. Amazing job!');
    beep(1320, 0.6);
    finishHiit(result, !!watchMode);
  }

  // Ties the routine to the watch workout covering the same time, or logs it on
  // its own when the watch wasn't used. When the watch ended it, the watch
  // workout's file is about to be logged, so the routine waits to join it and
  // that workout's celebration covers both.
  function finishHiit(result, endedByWatch) {
    player = null;
    watchMode = null;
    stepIndex = -1;
    const xpBefore = Progress.totals(state).xp;
    if (result.completed === 0) {
      goHome();
      return;
    }
    if (endedByWatch) {
      state.pendingHiit = result;
      saveState();
      setTab('today');
      if (liveInProgress()) snackbar('Nice work! End the activity on your watch to log it.');
      return;
    }
    const match = Progress.entries(state).reverse().find((e) => overlaps(e, result));
    let entry;
    if (match) {
      match.hiit = result;
      entry = match;
    } else if (liveInProgress()) {
      state.pendingHiit = result;
      saveState();
      setTab('today');
      snackbar('Nice work! End the activity on your watch to log it.');
      return;
    } else {
      entry = Progress.summarizeHiitOnly(result, profile.weightKg);
      state.log[entry.id] = entry;
    }
    const trophies = Progress.awardTrophies(state, Date.now());
    saveState();
    backupNow();
    tab = 'today';
    show('home');
    celebrate(entry, xpBefore, trophies);
  }

  function confirmEndPlayer() {
    if (!player) return goHome();
    if (!player.timer) {
      player = null;
      return goHome();
    }
    const paused = player.pausedLeft != null;
    if (!paused) togglePause();
    openDialog('End workout?', `You've finished ${player.completed} of ${player.total} intervals. They'll still count.`, 'End', () => {
      player.stop();
      figure.stop();
      finishHiit(player.result());
    }, () => {
      if (!paused) togglePause();
    });
    return null;
  }

  function togglePause() {
    if (!player) return;
    const paused = player.togglePause();
    $('pauseIcon').setAttribute('href', paused ? '#i-play' : '#i-pause');
    $('pauseBtn').setAttribute('aria-label', paused ? 'Resume' : 'Pause');
    // Resuming restarts the animation only; onPhase would repeat the cues.
    if (paused) figure.stop();
    else showExercise(player.phase, !['rest', 'break', 'ready'].includes(player.phase.kind));
  }

  // Celebration

  function celebrate(entry, xpBefore, trophies) {
    const now = Date.now();
    const gained = Progress.xpOf(entry);
    const before = Progress.levelOf(xpBefore);
    const after = Progress.levelOf(xpBefore + gained);
    const streak = Progress.streak(state, now);
    set('celebrateTitle', entry.hiit ? `${entry.hiit.routineName} complete!` : 'Workout complete!');
    set('celebrateSub', entryLine(entry));
    set('xpGain', `+${gained} XP`);
    set('levelUp', after.level > before.level ? `Level up! ⬆ ${after.level}` : '');
    set('celebrateLevel', `Level ${after.level} · ${after.title} · ${after.need - after.into} XP to next`);
    const bar = $('celebrateXp');
    bar.style.transition = 'none';
    bar.style.width = `${after.level > before.level ? 0 : before.into / before.need * 100}%`;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      bar.style.transition = '';
      bar.style.width = `${after.into / after.need * 100}%`;
    }));
    set('celebrateWeek', streak.metThisWeek
      ? `\u{1F525} Weekly goal met! ${streak.weeks}-week streak.`
      : `\u{1F525} ${streak.thisWeek} of ${streak.goal} active minutes this week. ${streak.goal - streak.thisWeek} to go.`);

    const records = Progress.recordsSetBy(state, entry);
    html('celebrateTrophies', trophies.map((t, i) => `<div class="celebrate-item" style="animation-delay:${0.3 + i * 0.15}s"><span class="t-icon">${t.icon}</span><span><b>Trophy: ${escape(t.name)}</b><span>${escape(t.desc)}</span></span></div>`).join(''));
    html('celebrateRecords', records.map((r) => {
      const value = r.pace ? clock(r.best.value) : r.best.value.toFixed(r.digits || 0);
      return `<div class="celebrate-item"><span class="t-icon">\u{1F3C5}</span><span><b>New record: ${escape(r.name)}</b><span>${value} ${r.unit}</span></span></div>`;
    }).join(''));
    $('celebrateStretch').hidden = Progress.kindOf(entry) === 'stretch';
    confetti();
    $('celebrate').hidden = false;
    if (native()) native().setCanGoBack(true);
  }

  function confetti() {
    const box = $('confetti');
    box.textContent = '';
    const colors = ['#2fc96f', '#2f9bf5', '#ff9a1f', '#ff4438', '#f5c542', '#62f08e'];
    for (let i = 0; i < 40; i++) {
      const piece = document.createElement('i');
      piece.style.left = `${Math.random() * 100}%`;
      piece.style.background = colors[i % colors.length];
      piece.style.animationDelay = `${Math.random() * 0.6}s`;
      piece.style.animationDuration = `${1.8 + Math.random() * 1.4}s`;
      box.append(piece);
    }
  }

  function closeCelebrate() {
    $('celebrate').hidden = true;
    if (screen === 'live') goHome();
    else show(screen === 'home' ? 'home' : screen);
  }

  // Dialog

  let dialogCancel = null;
  function openDialog(title, text, okLabel, onOk, onCancel) {
    set('dialogTitle', title);
    set('dialogText', text);
    set('dialogOk', okLabel);
    dialogAction = onOk;
    dialogCancel = onCancel || null;
    $('dialog').hidden = false;
  }

  function closeDialog(confirmed) {
    $('dialog').hidden = true;
    const action = confirmed ? dialogAction : dialogCancel;
    dialogAction = null;
    dialogCancel = null;
    if (action) action();
  }

  // Settings

  function renderSettings() {
    set('goalValue', String(state.settings.weeklyGoal));
    $('beepsToggle').checked = !!state.settings.beeps;
    $('voiceToggle').checked = !!state.settings.voice;
    renderBackup();
    renderTv();
  }

  function renderTv() {
    const n = native() && native().tvClients ? native().tvClients() : 0;
    set('tvStatus', n ? (n > 1 ? `${n} TVs connected.` : 'Connected to LiveLink TV.') : 'No TV connected.');
  }

  function renderBackup() {
    if (!native()) {
      set('backupStatus', 'Backup is available in the Android app.');
      return;
    }
    const status = JSON.parse(native().backupStatus());
    $('backupNow').hidden = !status.name;
    set('backupChoose', status.name ? 'Change file…' : 'Back up to…');
    if (!status.name) set('backupStatus', 'Not set up yet.');
    else if (status.error) set('backupStatus', `${status.name}: last backup failed (${status.error}).`);
    else set('backupStatus', `${status.name}${status.lastMs ? ` · backed up ${shortDate(status.lastMs)}` : ''}`);
  }

  function changeGoal(step) {
    state.settings.weeklyGoal = Math.max(30, Math.min(600, state.settings.weeklyGoal + step));
    set('goalValue', String(state.settings.weeklyGoal));
    saveState();
  }

  // Saved workouts and replays

  function parseWorkout(text) {
    return text.trim().split('\n').filter(Boolean).map((line) => line.split(',').slice(1).map(Number));
  }

  // Opens a saved workout finished, with every chart filled in. Workouts whose
  // raw data has been pruned, or HIIT done without the watch, have only their
  // summary left.
  function openEntry(entry) {
    commitDelete();
    const text = native() && !entry.id.startsWith('hiit_') ? native().readWorkout(entry.id) : '';
    if (!text) {
      snackbar(entry.hiit ? `${entry.hiit.completed} of ${entry.hiit.total} intervals · ${entryLine(entry)}` : 'Only the summary of this workout is kept.');
      return;
    }
    const packets = parseWorkout(text);
    const session = buildSession(packets);
    if (!session) return;
    reviewItem = entry;
    reviewPackets = packets;
    shown = session;
    show('review');
  }

  function play(packets, packetsPerSecond) {
    stopReplay();
    let localProfile = { ...profile };
    let session = null;
    let i = 0;
    const step = () => {
      for (let n = 0; n < Math.ceil(packetsPerSecond / 20) && i < packets.length; n++) {
        const p = packets[i++];
        if (p[0] === PROFILE_PACKET) localProfile = { ...localProfile, ...parseProfile(p) };
        const next = apply(session, p, localProfile);
        if (next && next !== session) {
          session = next;
          shown = session;
          if (screen !== 'replay') show('replay');
        }
      }
      if (shown) render();
      if (i >= packets.length) stopReplay();
    };
    replayTimer = setInterval(step, 50);
  }

  function stopReplay() {
    if (replayTimer) clearInterval(replayTimer);
    replayTimer = null;
  }

  function exportShown() {
    if (!shown || !native()) return;
    const startMs = reviewItem ? reviewItem.startMs : Date.now() - shown.t * 1000;
    const { fileName, text } = Export.build(shown, startMs, statute());
    native().shareCsv(fileName, text);
  }

  // Scrubbing a chart reads out that moment on all three strips.
  function trackCursor(canvas) {
    const move = (e) => {
      const rect = canvas.getBoundingClientRect();
      const plot = rect.width - Charts.PAD.left - Charts.PAD.right;
      cursorFrac = Math.min(1, Math.max(0, (e.clientX - rect.left - Charts.PAD.left) / plot));
      render();
    };
    canvas.addEventListener('pointerdown', move);
    canvas.addEventListener('pointermove', (e) => { if (e.pressure > 0) move(e); });
    const clear = () => { cursorFrac = null; render(); };
    canvas.addEventListener('pointerup', clear);
    canvas.addEventListener('pointerleave', clear);
    canvas.addEventListener('pointercancel', clear);
  }

  // Wiring

  ['hrChart', 'powerChart', 'rateChart'].forEach((id) => trackCursor($(id)));
  document.querySelectorAll('.nav-item').forEach((el) => el.addEventListener('click', () => setTab(el.dataset.tab)));
  $('navBack').addEventListener('click', back);
  $('settingsBtn').addEventListener('click', () => show('settings'));
  $('shareBtn').addEventListener('click', exportShown);
  $('fab').addEventListener('click', () => { if (fabAction) fabAction(); });
  $('liveCard').addEventListener('click', () => show('live'));
  $('snackUndo').addEventListener('click', undoDelete);
  $('celebrateDone').addEventListener('click', closeCelebrate);
  $('celebrateStretch').addEventListener('click', () => {
    $('celebrate').hidden = true;
    openRoutine('stretch');
  });
  $('dialogOk').addEventListener('click', () => closeDialog(true));
  $('dialogCancel').addEventListener('click', () => closeDialog(false));
  $('pauseBtn').addEventListener('click', togglePause);
  $('startNoWatch').addEventListener('click', () => beginPlayer(null, 0));
  $('skipBtn').addEventListener('click', () => player && player.skip());
  $('prevBtn').addEventListener('click', () => player && player.back());
  $('goalDown').addEventListener('click', () => changeGoal(-30));
  $('goalUp').addEventListener('click', () => changeGoal(30));
  $('beepsToggle').addEventListener('change', (e) => { state.settings.beeps = e.target.checked; saveState(); });
  $('voiceToggle').addEventListener('change', (e) => { state.settings.voice = e.target.checked; saveState(); });
  $('backupChoose').addEventListener('click', () => native() && native().chooseBackup());
  $('backupNow').addEventListener('click', () => { backupNow(); snackbar('Backing up…'); });
  $('restoreBtn').addEventListener('click', () => {
    if (!native()) return;
    openDialog('Restore from backup?', 'This replaces the workouts, trophies and progress on this phone with the ones in the backup file.', 'Restore', () => native().chooseRestore());
  });
  window.addEventListener('scroll', () => document.querySelector('.appbar').classList.toggle('scrolled', window.scrollY > 4), { passive: true });
  setInterval(() => {
    renderLinks();
    if (screen === 'home' && tab === 'today') renderLiveCard();
  }, 1000);

  set('pepTalk', PEP_TALKS[Math.floor(Math.random() * PEP_TALKS.length)]);

  window.LL = {
    onPacket: onLivePacket,
    onStatus(text) { set('idleStatus', text); },
    onBackupChanged() { if (screen === 'settings') renderBackup(); },
    onTvChanged() { if (screen === 'settings') renderTv(); },
    back,
  };

  loadState();
  syncLog();
  show('home');

  // Desktop previews: dashboard/index.html?demo=row opens a recorded session
  // finished, &at=600 stops it at that second, and &tab=progress opens a tab.
  const params = new URLSearchParams(location.search);
  if (params.get('tab')) setTab(params.get('tab'));
  const demo = params.get('demo');
  if (demo) {
    const script = document.createElement('script');
    script.src = 'fixtures.js';
    script.onload = () => {
      const end = parseInt(params.get('at'), 10) || Infinity;
      const packets = window.FIXTURES[demo].filter((p) => p[F.TIMER_MS] / 1000 <= end);
      shown = buildSession(packets);
      reviewPackets = packets;
      if (shown) show('review');
    };
    document.head.append(script);
  }
})();
