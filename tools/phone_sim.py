#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Pretends to be the LiveLink phone app for LiveLink TV, with no watch or bike.

Announces _livelink._tcp on the LAN (needs avahi-publish) and streams packets
for a ride plan at --rate times real speed:

    python3 tools/phone_sim.py --plan knob_ladder --rate 10
"""
import argparse
import json
import socket
import subprocess
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
N = 30   # packet length: fields up to 29


def packet(seq, t, state, step, code, dist, speed, hr, cad):
    p = [-1] * N
    p[0], p[1], p[2], p[3] = 3, seq, int(t * 1000), state
    p[4], p[5], p[6], p[7] = hr, cad, int(speed * 100), int(dist)
    p[23] = 1
    p[26], p[27] = code, step
    return {'t': 'pkt', 'p': p}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--plan', default='knob_ladder')
    ap.add_argument('--rate', type=float, default=1.0)
    ap.add_argument('--wait', type=float, default=8.0, help='seconds idle before "pressing Start"')
    a = ap.parse_args()
    plan = json.loads((ROOT / f'android/tv/src/main/assets/world/plans/{a.plan}.json').read_text())
    srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(('0.0.0.0', 0)); srv.listen(2)
    port = srv.getsockname()[1]
    pub = subprocess.Popen(['avahi-publish-service', 'LiveLink Simulator', '_livelink._tcp', str(port)])
    print(f'announced on port {port}; waiting for the TV')
    try:
        conn, addr = srv.accept()
        print('TV connected from', addr)
        send = lambda m: conn.sendall((json.dumps(m) + '\n').encode())
        send({'t': 'hello', 'name': 'Simulator', 'v': 1})
        t0 = time.time()
        while time.time() - t0 < a.wait:
            send({'t': 'ping'}); time.sleep(1)
        seq, t, dist, hr = 0, 0.0, 0.0, 95
        bounds = []
        acc = 0
        for i, s in enumerate(plan['steps']):
            bounds.append((acc, acc + s['seconds'], i)); acc += s['seconds']
        while t < acc + 1:
            step = next((i for lo, hi, i in bounds if lo <= t < hi), len(plan['steps']) - 1)
            k = plan['steps'][step]['knob']
            speed = 8.4 + 0.3 * ((seq % 7) - 3) / 3      # ~19 mph at 85 rpm
            hr += ((100 + 5.5 * k) - hr) * 0.03
            send(packet(seq, t, 3, step, plan['code'], dist, speed, round(hr), 85))
            seq += 1; t += 1; dist += speed
            time.sleep(1 / a.rate)
        send(packet(seq, t, 0, -1, -1, dist, 0, round(hr), 0))
        print('ride finished')
        time.sleep(3)
    finally:
        pub.terminate()


main()
