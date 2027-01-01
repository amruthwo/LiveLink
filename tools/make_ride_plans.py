#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Writes LiveLink ride plans as both a Garmin FIT workout and a TV plan.

One source for both, so the watch and the TV agree on every step:

    tools/.venv/bin/python tools/make_ride_plans.py

writes watch_workouts/LiveLink_<id>.fit (copy to GARMIN/NewFiles on the watch)
android/tv/src/main/assets/world/plans/<id>.json, and the phone's spoken-cue copy
android/app/src/main/assets/dashboard/plans.js. Each watch step's notes carry
"LL:<code>:<step>", which the LiveLink data field sends to the phone and TV.

The knob is a felt-pad brake: k counts quarter turns up from fully off
(0 = turned all the way back, 18 = locked, 4.5 turns).

Route workouts follow a trail's real elevation: their steps are distances, so
the watch moves to the next step just as the TV reaches that part of the road
(the TV places the rider by the watch's distance). The knob for a grade is the
same as in the endless world: k = 2 + grade / 1.2 %.
"""
import json
import time
from pathlib import Path

import numpy as np

from fit_tool.fit_file_builder import FitFileBuilder
from fit_tool.profile.messages.file_id_message import FileIdMessage
from fit_tool.profile.messages.workout_message import WorkoutMessage
from fit_tool.profile.messages.workout_step_message import WorkoutStepMessage
from fit_tool.profile.profile_type import FileType, Intensity, Manufacturer, Sport, SubSport, WorkoutStepDuration, WorkoutStepTarget

ROOT = Path(__file__).resolve().parents[1]
CADENCE = (80, 90)


def turns(k):
    whole, q = divmod(k, 4)
    frac = ['', '1/4', '1/2', '3/4'][q]
    if not whole:
        return f'{frac} turn' if frac else 'off'
    return f'{whole} {frac} turns'.replace('  ', ' ') if frac else f'{whole} turn{"s" if whole > 1 else ""}'


def knob_ladder():
    steps = [{'name': 'Warm up k2', 'kind': 'warmup', 'seconds': 300, 'knob': 2,
              'note': 'Knob fully off, then +2 quarter turns.'}]
    for k in range(3, 15):
        steps.append({'name': f'Knob k{k}', 'kind': 'work', 'seconds': 90, 'knob': k,
                      'note': f'+1/4 turn, {turns(k)} from off. 85 rpm.'})
    steps.append({'name': 'Cool down k2', 'kind': 'cooldown', 'seconds': 180, 'knob': 2,
                  'note': 'Back to 2 quarter turns. Easy spin.'})
    return {'id': 'knob_ladder', 'name': 'Knob Ladder', 'code': 6, 'cadence': CADENCE,
            'trail': 'moab-128', 'steps': steps}


ROUTES = ROOT / 'android/tv/src/main/assets/world/routes'
START_S = 30            # the TV puts watch distance 0 at this point on the route
END_GAP = 70            # and stops this far before the end
MIN_STEP = 500          # metres: shorter changes are folded into a neighbour


def knob_for(grade, cap):
    return int(max(1, min(cap, round(2 + grade * 100 / 1.2))))


def route_plan(pid, name, code, trail, cap, warm_m=2000, cool_m=1500, blurb=''):
    """Distance steps that follow the trail's grade."""
    meta = json.loads((ROUTES / trail / 'route.json').read_text())
    e = np.array([p[2] for p in meta['points']], float)
    step = meta['step']
    s = np.arange(len(e)) * step
    end = meta['length'] - END_GAP
    # Grade felt over ~300 m: shorter bumps don't deserve a knob change.
    w = int(150 / step)
    ep = np.pad(e, w, mode='edge')
    grade = (ep[2 * w:] - ep[:-2 * w]) / (2 * w * step)
    d = np.arange(0, end - START_S, 50.0)                 # watch distance, 50 m bins
    k = np.array([knob_for(np.interp(START_S + x, s, grade), cap) for x in d])
    g = np.array([np.interp(START_S + x, s, grade) for x in d])
    k[d < warm_m] = np.minimum(k[d < warm_m], 3)
    k[d >= d[-1] + 50 - cool_m] = 2
    # Runs of one knob, then fold short runs into the closer-knobbed neighbour.
    runs = []
    for i, kk in enumerate(k):
        if runs and runs[-1][2] == kk:
            runs[-1][1] = i + 1
        else:
            runs.append([i, i + 1, int(kk)])
    while True:
        lens = [(b - a) * 50 for a, b, _ in runs]
        short = [i for i, L in enumerate(lens) if L < MIN_STEP]
        if not short or len(runs) == 1:
            break
        i = min(short, key=lambda j: lens[j])
        nb = [j for j in (i - 1, i + 1) if 0 <= j < len(runs)]
        j = min(nb, key=lambda j: (abs(runs[j][2] - runs[i][2]), -lens[j]))
        a, b = sorted((i, j))
        keep = runs[j][2]
        runs[a:b + 1] = [[runs[a][0], runs[b][1], keep]]
        # Merge any neighbours that now match.
        merged = []
        for r in runs:
            if merged and merged[-1][2] == r[2]:
                merged[-1][1] = r[1]
            else:
                merged.append(r)
        runs = merged
    steps = []
    total = len(d) * 50
    for n, (a, b, kk) in enumerate(runs):
        meters = (b - a) * 50 if n < len(runs) - 1 else total - a * 50
        gr = float(np.mean(g[a:b])) * 100
        if n == 0:
            kind, label = 'warmup', 'Warm up'
        elif n == len(runs) - 1 and kk == 2 and a * 50 >= total - cool_m - 1:
            kind, label = 'cooldown', 'Cool down'
        else:
            kind = 'work' if kk >= 5 else 'rest' if kk <= 2 else 'work'
            label = 'Climb' if gr > 2.5 else 'Descent' if gr < -1.5 else 'Rolling' if abs(gr) > 0.8 else 'Flat'
        km = a * 50 / 1000
        steps.append({'name': f'{label} k{kk}', 'kind': kind, 'meters': int(meters), 'knob': kk,
                      'seconds': int(round(meters / 8.0)), 'grade': round(gr, 1), 'at': int(a * 50),
                      'note': f'{turns(kk)} from off. {gr:+.0f}% from km {km:.1f}.'})
    return {'id': pid, 'name': name, 'code': code, 'cadence': CADENCE, 'trail': trail,
            'blurb': blurb, 'by': 'distance', 'steps': steps}


def route_plans():
    return [
        route_plan('big_sur', 'Big Sur Rollers', 7, 'big-sur', 7,
                   blurb='Coastal rollers over Bixby Bridge, three short climbs.'),
        route_plan('tahoe_shore', 'Tahoe Shoreline', 8, 'tahoe-east', 7,
                   blurb='Easy lakeside miles, then two climbs above Sand Harbor.'),
        route_plan('red_rock', 'Red Rock Loop', 9, 'red-rock', 8,
                   blurb='Climb 8 km to the high point, then fly back down.'),
        route_plan('sun_road', 'Going-to-the-Sun', 10, 'sun-road', 7,
                   blurb='Easy along McDonald Creek, then a steady 8 km climb.'),
        route_plan('trail_ridge', 'Trail Ridge Climb', 11, 'trail-ridge', 7,
                   blurb='The big one: 14 km of climbing toward the tundra.'),
        route_plan('moab_river', 'Moab River Cruise', 12, 'moab-128', 5,
                   blurb='Easy recovery spin beside the Colorado River, nearly flat.'),
    ]


INTENSITY = {'warmup': Intensity.WARMUP, 'work': Intensity.ACTIVE, 'cooldown': Intensity.COOLDOWN, 'rest': Intensity.REST}


def fit(plan):
    b = FitFileBuilder(auto_define=True, min_string_size=50)
    fid = FileIdMessage()
    fid.type = FileType.WORKOUT
    fid.manufacturer = Manufacturer.DEVELOPMENT.value
    fid.product = 0
    fid.time_created = round(time.time() * 1000)
    fid.serial_number = 0x4C4C0000 + plan['code']
    b.add(fid)
    w = WorkoutMessage()
    w.workout_name = f"LiveLink {plan['name']}"
    w.sport = Sport.CYCLING
    w.sub_sport = SubSport.INDOOR_CYCLING
    w.num_valid_steps = len(plan['steps'])
    b.add(w)
    for n, s in enumerate(plan['steps']):
        st = WorkoutStepMessage()
        st.message_index = n
        st.workout_step_name = s['name']
        st.notes = f"LL:{plan['code']}:{n}"   # read by the data field; the name is what the watch shows
        if 'meters' in s:
            st.duration_type = WorkoutStepDuration.DISTANCE
            st.duration_distance = float(s['meters'])
        else:
            st.duration_type = WorkoutStepDuration.TIME
            st.duration_time = float(s['seconds'])
        st.target_type = WorkoutStepTarget.CADENCE
        st.target_value = 0
        st.custom_target_value_low = plan['cadence'][0]
        st.custom_target_value_high = plan['cadence'][1]
        st.intensity = INTENSITY[s['kind']]
        b.add(st)
    return b.build()


def main():
    plans = [knob_ladder()] + route_plans()
    phone = {p['code']: p for p in plans}
    (ROOT / 'android/app/src/main/assets/dashboard/plans.js').write_text(
        '// Generated by tools/make_ride_plans.py: ride plans by watch routine code.\n'
        f'window.RIDE_PLANS = {json.dumps(phone, indent=1)};\n')
    for plan in plans:
        fit(plan).to_file(str(ROOT / 'watch_workouts' / f"LiveLink_{plan['id']}.fit"))
        (ROOT / 'android/tv/src/main/assets/world/plans' / f"{plan['id']}.json").write_text(json.dumps(plan, indent=1))
        total = sum(s['seconds'] for s in plan['steps'])
        dist = sum(s.get('meters', 0) for s in plan['steps'])
        print(f"{plan['name']}: {len(plan['steps'])} steps, ~{total // 60}:{total % 60:02d}"
              + (f", {dist / 1000:.1f} km: " + ' '.join(f"k{s['knob']}" for s in plan['steps']) if dist else ''))
    (ROOT / 'android/tv/src/main/assets/world/plans/index.json').write_text(json.dumps(
        [{'code': p['code'], 'id': p['id'], 'name': p['name'], 'trail': p['trail'], 'blurb': p.get('blurb', '')} for p in plans], indent=1))


main()
