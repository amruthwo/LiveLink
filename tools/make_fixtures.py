"""Builds the dashboard's replay data from real sessions.

Usage: make_fixtures.py <ride.fit> <row_log.csv> <fixtures.js>
Needs fitdecode. Packets follow the v2 layout in the dashboard's app.js.
"""
import csv
import json
import sys

import fitdecode


def bike_packets(path):
    packets = []
    start = None
    with fitdecode.FitReader(path, check_crc=fitdecode.CrcCheck.DISABLED) as reader:
        for frame in reader:
            if not isinstance(frame, fitdecode.FitDataMessage) or frame.name != "record":
                continue
            r = {f.name: f.value for f in frame.fields}
            start = start or r["timestamp"]
            ms = int((r["timestamp"] - start).total_seconds() * 1000)
            fat, carbs = r.get("Fat Burned"), r.get("Carbs Burned")
            # The fat/carbs field splits Garmin's calories at 9 and 4 kcal/g.
            kcal = round(fat * 9 + carbs * 4) if fat is not None and carbs is not None else -1
            speed = r.get("enhanced_speed")
            packets.append([2, len(packets) + 1, ms, 3, r.get("heart_rate") or -1,
                            r.get("cadence") if r.get("cadence") is not None else -1,
                            int(speed * 100) if speed is not None else -1,
                            int(r.get("distance") or 0), kcal, 0, 0, 0,
                            0, 0, 0, -1, -1, -1, -1, -1, -1, -1, -1, 1, -1, -1])
    return packets


def row_packets(path):
    packets = []
    with open(path) as f:
        for r in csv.DictReader(f):
            if int(r["timer_state"]) != 3 or int(r["rower_state"]) != 4:
                continue
            row = [int(v) for k, v in r.items() if k != "phone_ms"]
            packets.append(row + [2, -1, -1])
    return packets


bike, row, out = sys.argv[1:4]
with open(out, "w") as f:
    f.write("window.FIXTURES=" + json.dumps({"bike": bike_packets(bike), "row": row_packets(row)}, separators=(",", ":")) + ";\n")
