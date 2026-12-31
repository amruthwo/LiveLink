"""Writes LiveLink's HIIT routines as Garmin FIT workout files.

The routines come from the app's own hiit.js, printed by hiit_phases.html, so the
watch and the phone always agree on every step:

    google-chrome --headless=new --allow-file-access-from-files --dump-dom \\
        file://$PWD/tools/hiit_phases.html > /tmp/phases.html
    python3 tools/make_hiit_workouts.py /tmp/phases.html watch_workouts/

Each step's notes carry "LL:<routine>:<step>", which the LiveLink data field
reads back so the phone can show the move the watch is timing. Copy the .fit
files to GARMIN/NewFiles on the watch. Needs fit-tool.
"""
import html
import json
import re
import sys
from pathlib import Path

from fit_tool.fit_file_builder import FitFileBuilder
from fit_tool.profile.messages.file_id_message import FileIdMessage
from fit_tool.profile.messages.workout_message import WorkoutMessage
from fit_tool.profile.messages.workout_step_message import WorkoutStepMessage
from fit_tool.profile.profile_type import FileType, Intensity, Manufacturer, Sport, SubSport, WorkoutStepDuration, WorkoutStepTarget

INTENSITY = {
    'warmup': Intensity.WARMUP,
    'work': Intensity.ACTIVE,
    'rest': Intensity.REST,
    'break': Intensity.REST,
}


def build(routine, created_ms):
    builder = FitFileBuilder(auto_define=True, min_string_size=50)

    file_id = FileIdMessage()
    file_id.type = FileType.WORKOUT
    file_id.manufacturer = Manufacturer.DEVELOPMENT.value
    file_id.product = 0
    file_id.time_created = created_ms
    file_id.serial_number = 0x4C4C0000 + routine['code']
    builder.add(file_id)

    # The phone's "get ready" countdown isn't a watch step: pressing Start is
    # the cue, so the watch begins at the first warm-up move.
    steps = [(i, p) for i, p in enumerate(routine['phases']) if p['kind'] != 'ready']

    workout = WorkoutMessage()
    workout.workout_name = f"LiveLink {routine['name']}"
    workout.sport = Sport.HIIT
    workout.sub_sport = SubSport.HIIT
    workout.num_valid_steps = len(steps)
    builder.add(workout)

    for n, (index, phase) in enumerate(steps):
        step = WorkoutStepMessage()
        step.message_index = n
        step.workout_step_name = phase['name']
        step.notes = f"LL:{routine['code']}:{index}"
        step.duration_type = WorkoutStepDuration.TIME
        step.duration_time = float(phase['seconds'])
        step.target_type = WorkoutStepTarget.OPEN
        # Stretch holds are a cool-down, not work, on the watch too.
        step.intensity = Intensity.COOLDOWN if routine.get('kind') == 'stretch' and phase['kind'] == 'work' else INTENSITY[phase['kind']]
        builder.add(step)

    return builder.build()


def main():
    dump, out_dir = sys.argv[1], Path(sys.argv[2])
    text = html.unescape(re.search(r'<pre id="out">(.*?)</pre>', Path(dump).read_text(), re.S).group(1))
    out_dir.mkdir(parents=True, exist_ok=True)
    created_ms = round(Path(dump).stat().st_mtime * 1000)
    for routine in json.loads(text):
        name = f"LiveLink_HIIT_{routine['id']}.fit"
        build(routine, created_ms).to_file(str(out_dir / name))
        steps = sum(1 for p in routine['phases'] if p['kind'] != 'ready')
        seconds = sum(p['seconds'] for p in routine['phases'] if p['kind'] != 'ready')
        print(f"{name}: {steps} steps, {seconds // 60}:{seconds % 60:02d}")


main()
