# LiveLink

Live workout stats from a Forerunner 955 on an Android phone, for indoor bike and rowing sessions.

A Connect IQ data field runs inside the normal Garmin activity and sends a packet to the phone about once a second. In rowing activities it also connects to the rower and records its values in the FIT file. The Android app hosts a web dashboard and keeps workout history. Nothing leaves the phone unless you export a workout.

```
Bike sensors (ANT+) -> watch -----------.
                                         +-> data field -> Garmin phone link -> Android app
Rower (Bluetooth FTMS) -> data field ---'
```

## Layout

- `watch/` Connect IQ data field (Monkey C)
- `android/` Android app (Kotlin), with the dashboard in `app/src/main/assets/dashboard/`
- `tools/make_fixtures.py` builds the dashboard's replay data from recorded sessions
- `Fit Files - Examples/` sample activities used to work out the data

## Building the data field

```bash
cd watch
~/.Garmin/ConnectIQ/Sdks/connectiq-sdk-lin-9.2.0-2026-06-09-92a1605b2/bin/monkeyc \
  -d fr955 -f monkey.jungle -o bin/livelink.prg \
  -y ~/Projects/Floatface/garmin-app/developer_key.der -l 3
```

Copy `bin/livelink.prg` to `GARMIN/Apps/` on the watch.

## Building the Android app

```bash
cd android
export JAVA_HOME=~/Android/jdk ANDROID_HOME=~/Android/Sdk
./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

This machine is ARM64 with a 16K page size, which needs a few workarounds:

- `sdkmanager` no longer runs here, because it now launches an x86-64 binary. The platform and build tools were unpacked by hand into `~/Android/Sdk`, so `buildToolsVersion` is pinned to the installed version.
- Google ships `aapt2` for x86-64 only, and FEX hangs on this kernel. `~/Android/aapt2-qemu/aapt2` runs it through QEMU with libraries from `~/Android/x86root`, and `android/gradle.properties` points Gradle at it.
- `~/Android/jdk` is a local JDK 21, since the system Java has no compiler.

[android-studio-aarch64-install](https://github.com/DesktopECHO/android-studio-aarch64-install) is an unofficial route to native ARM64 tools and Android Studio, tested on Fedora Asahi 44.

## Workout history

`WorkoutStore` writes each workout to the app's private storage as it happens, one packet per line, and stops when the watch ends the activity. It keeps the newest 100 unstarred workouts; starred ones are never pruned. An hour is about 300 KB. Workouts under 30 seconds are dropped. Uninstalling the app deletes the history; `adb install -r` keeps it.

On the home page, swipe a workout left to delete it (with undo) or right to star or unstar it. Tap it to review, replay or export it. Export builds a readable CSV in `export.js` -- a summary block, then one row per second with titled columns -- and hands it to Android's share menu through `ExportProvider`.

## Motivation and HIIT

The app has four tabs (Today, History, Progress, Workouts), with settings behind the gear icon.

- `progress.js` turns workouts into XP, levels, a weekly-goal streak with freezes, about 30 trophies, personal records and the weight trend. It keeps a summary of every workout in `progress.json`, so trophies and totals outlive pruned workout files. Active minutes follow Garmin's intensity minutes: zones 2-3 count once, zones 4-5 twice.
- The Progress tab opens with a year calendar: twelve month grids where each day's colour gets brighter and warmer with that day's calories (or active minutes or XP), on a square-root scale capped at the 95th-percentile day. A bar beside each week marks a met weekly goal or a freeze, and a ring tracks the year against 52 goal weeks. Tap a day to see its workouts.
- `hiit.js` holds the exercises and routines (Full, Express, Low impact) and the interval timer. `body.js` draws the muscle maps and the animated figure from key poses.
- A HIIT session done alongside the watch's HIIT activity is merged with that workout. Without the watch, it's logged on its own with a MET-based calorie estimate.
- Backup writes one zip -- `progress.json` plus the workout files -- to a file picked once through Android's file picker (`Backup.kt`), and rewrites it after each workout. Restore replaces local data from that zip.

## HIIT with the watch

- **Watch workouts:** `tools/make_hiit_workouts.py` writes each routine as a FIT workout (`watch_workouts/`) from the app's own `hiit.js`; see the script for the two commands. Copy the `.fit` files to `GARMIN/NewFiles` on the watch. Every step's notes carry `LL:<routine>:<step>`. The data field sends that tag, plus a checksum of the step name as a fallback, so the phone opens the routine and follows whichever step the watch is on (`follow` mode).
- **Plain HIIT activity:** Start in the app waits for the watch's timer, then the phone keeps time and pauses with the watch (`sync` mode). "Start without the watch" runs on the phone alone.
- **Drawings:** `art/` holds 24 exercises from [Workout Guide](https://github.com/bryllim/workout-guide), based on Everkinetic artwork (CC BY-SA 4.0; see `art/ATTRIBUTION.md`). Front kicks and two high kicks + jump have no matching drawing and use the stick figure.
- **Routines:** Full HIIT (the video's structure, with six leg-heavy jumps and the two kicks swapped for strength moves: reverse snow angels, glute bridges, pike push-ups, supermans, prone Y raises and single-leg Romanian deadlifts), Express, Low impact, Strength (two rounds of 9 moves at 40/20, aimed at upper back, posterior chain and shoulders), and Stretch (12 holds of 40 s, offered after any workout). All are HIIT workouts on the watch. Stretching doesn't count toward active minutes.
- **Not yet confirmed on the watch:** whether it keeps step notes (the name checksum covers that), and whether it accepts the Full workout's 88 steps.

## Dashboard

Open `dashboard/index.html?demo=row` or `?demo=bike` in a desktop browser to preview a recorded session, and add `&at=600` to stop at a given second. These test sessions aren't shown in the app. `dashboard/test.html` checks `science.js` against those sessions, including fuel and time in zone against the values recorded by the watch.

How the estimates work:

- **Fuel:** Garmin's calories split by a heart rate curve fitted to the fat/carbs data field. It matches that field's totals to within 0.2 g across the four fitted sessions.
- **Power:** speed squared on the bike and the rower's filtered power on the rower give the moment-to-moment shape. Steady stretches slowly scale it to metabolic power, at 22% efficiency cycling and 20% rowing.
- **VO2 and METs:** energy rate converted with the Weir equation, using the fuel mix.
- **Training load:** Banister TRIMP.
- **Efficiency and decoupling:** output per heartbeat -- estimated power on the bike, speed on the rower. The rower's own power reading climbs with stroke rate even when speed doesn't, so it misleads here.

## Rower protocol (Yosuda H-187)

Standard Fitness Machine Service (`0x1826`), advertised as `H-187-` plus six hex digits. It accepts one client at a time, and the console blanks while connected.

Rower Data (`0x2AD1`) sends two packets each second:

| Flags | Contents |
|---|---|
| `0x00FE` | stroke rate (0.5/min units), stroke count, average rate, distance, pace, average pace, power, average power, resistance |
| `0x0900` | stroke rate, stroke count, energy, elapsed time |

Machine Status (`0x2ADA`) reports start, pause and reset events. Vendor characteristic `FFF1` repeats the same values about ten times a second and isn't used.

Stroke rate, pace and power refresh only about every 7 seconds. Distance moves in 6 m ticks in a burst on each stroke, and reads about 4x the console, based on one comparison. Stroke count, stroke rate and elapsed time look reliable. Energy and average power do not.

## Future ideas

- **HIIT lag:** the phone runs about 2 s behind the watch in watch-led workouts. Send the watch timer at each step change and estimate link latency on the phone.
- **Progress screen:** richer visuals and animation for totals and records.
- **Other activities:** the data field can run in any activity, but the dashboard currently treats everything that isn't rowing as indoor cycling. Add sport detection and per-sport tiles, starting with outdoor cycling and running.
- **Outdoor data:** send altitude, ascent and grade from `Activity.Info`, and consider location, which needs the Positioning permission. Add climb charts and route-aware insights.
- **Outdoor power:** the indoor speed model doesn't hold outside, where it needs grade, weight and an allowance for wind.
- **Outdoor use:** check phone battery with the screen on, sunlight readability, and how the Garmin phone link behaves on the move.
- **iOS:** a Cloudflare relay remains an option, ideally with end-to-end encryption.
