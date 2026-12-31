import Toybox.Activity;
import Toybox.Communications;
import Toybox.FitContributor;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.UserProfile;
import Toybox.WatchUi;

// A transmit that never reports back would otherwise stall sending for the
// rest of the workout, so give up on it after this long.
const TRANSMIT_TIMEOUT_MS = 10000;

// Bumped whenever the packet layout below changes. The dashboard reads it.
const PACKET_VERSION = 3;
const PROFILE_PACKET = 200;
const PROFILE_EVERY_SEQ = 30;

const LINK_FRESH_MS = 5000;

// LiveLink's HIIT workout files mark each step's notes with "LL:<routine>:<step>"
// so the phone can show the move the watch is timing.
const STEP_TAG = "LL:";
const NAME_HASH_MOD = 1000003;

const SPORT_CODE_OTHER = 0;
const SPORT_CODE_CYCLING = 1;
const SPORT_CODE_ROWING = 2;
// HIIT, cardio and strength sessions: heart rate and calories, no machine.
const SPORT_CODE_TRAINING = 3;

// The rower's distance counter reads about 4x its own console. Based on one
// comparison, so the dashboard treats this as a calibration value too.
const ROWER_DISTANCE_SCALE = 0.25;
// Rower power above this is a sensor spike, not rowing.
const ROWER_POWER_LIMIT = 500;
const SPEED_WINDOW_S = 30;

// Counts how transmits end. Only one is ever in flight -- forum reports say
// the phone link silently drops messages when they're sent faster than they
// complete.
class TransmitListener extends Communications.ConnectionListener {

    var ok as Number = 0;
    var failed as Number = 0;
    var inFlight as Boolean = false;
    var lastOkMs as Number?;

    function initialize() {
        ConnectionListener.initialize();
    }

    function onComplete() as Void {
        ok += 1;
        inFlight = false;
        lastOkMs = System.getTimer();
    }

    function onError() as Void {
        failed += 1;
        inFlight = false;
    }
}

// Reads the workout once a second and sends it to the phone. In a rowing
// activity it also connects to the rower once the activity starts and records
// the rower's values in the FIT file. The on-watch view is only a connection
// indicator.
class LiveLinkField extends WatchUi.DataField {

    private var _rower as RowerLink;
    private var _listener as TransmitListener = new TransmitListener();
    private var _seq as Number = 0;
    private var _timedOut as Number = 0;
    private var _sentAtMs as Number = 0;
    private var _rowerStarted as Boolean = false;
    private var _sportCode as Number = SPORT_CODE_OTHER;

    private var _strokeRateField as FitContributor.Field?;
    private var _distanceField as FitContributor.Field?;
    private var _speedField as FitContributor.Field?;
    private var _powerField as FitContributor.Field?;
    private var _distanceHistory as Array<Number> = [];

    function initialize(rower as RowerLink) {
        DataField.initialize();
        _rower = rower;

        var profile = Activity.getProfileInfo();
        if (profile != null && profile.sport == Activity.SPORT_CYCLING) {
            _sportCode = SPORT_CODE_CYCLING;
        } else if (profile != null && profile.sport == Activity.SPORT_ROWING) {
            _sportCode = SPORT_CODE_ROWING;
            createRowerFields();
        } else if (profile != null && (profile.sport == Activity.SPORT_HIIT || profile.sport == Activity.SPORT_TRAINING)) {
            _sportCode = SPORT_CODE_TRAINING;
        }
    }

    private function createRowerFields() as Void {
        _strokeRateField = createField("Stroke Rate", 0, FitContributor.DATA_TYPE_UINT8, { :mesgType => FitContributor.MESG_TYPE_RECORD, :units => "spm" });
        _distanceField = createField("Rower Distance", 1, FitContributor.DATA_TYPE_UINT32, { :mesgType => FitContributor.MESG_TYPE_RECORD, :units => "m" });
        _speedField = createField("Rower Speed", 2, FitContributor.DATA_TYPE_FLOAT, { :mesgType => FitContributor.MESG_TYPE_RECORD, :units => "m/s" });
        _powerField = createField("Rower Power", 3, FitContributor.DATA_TYPE_UINT16, { :mesgType => FitContributor.MESG_TYPE_RECORD, :units => "W" });
    }

    function compute(info as Activity.Info) as Void {
        // Scanning before the activity starts delayed phone updates in testing.
        if (!_rowerStarted && _sportCode == SPORT_CODE_ROWING && info.timerState == Activity.TIMER_STATE_ON) {
            _rowerStarted = true;
            _rower.start();
        }

        if (_rower.state == ROWER_STREAMING) {
            recordRower();
        }

        var now = System.getTimer();
        if (_listener.inFlight) {
            if (now - _sentAtMs < TRANSMIT_TIMEOUT_MS) {
                return;
            }
            _timedOut += 1;
            _listener.inFlight = false;
        }

        _seq += 1;
        _listener.inFlight = true;
        _sentAtMs = now;
        var packet = _seq % PROFILE_EVERY_SEQ == 1 ? buildProfilePacket() : buildPacket(info);
        try {
            Communications.transmit(packet, null, _listener);
        } catch (e instanceof Lang.Exception) {
            _listener.inFlight = false;
            _listener.failed += 1;
        }
    }

    private function recordRower() as Void {
        var distance = _rower.distance;
        if (distance == null) {
            return;
        }

        var scaled = (distance * ROWER_DISTANCE_SCALE).toNumber();
        _distanceHistory.add(scaled);
        if (_distanceHistory.size() > SPEED_WINDOW_S) {
            _distanceHistory = _distanceHistory.slice(1, _distanceHistory.size());
        }

        setField(_distanceField, scaled);
        setField(_strokeRateField, _rower.strokeRateHalves != null ? (_rower.strokeRateHalves as Number) / 2 : null);
        if (_rower.power != null && (_rower.power as Number) <= ROWER_POWER_LIMIT) {
            setField(_powerField, _rower.power);
        }
        if (_distanceHistory.size() > 1) {
            var meters = scaled - _distanceHistory[0];
            setField(_speedField, meters.toFloat() / (_distanceHistory.size() - 1));
        }
    }

    private function setField(field as FitContributor.Field?, value as Numeric?) as Void {
        if (field != null && value != null) {
            field.setData(value);
        }
    }

    // A flat array of numbers keeps the packet small. -1 means no value, and
    // the dashboard's app.js holds the matching field order.
    private function buildPacket(info as Activity.Info) as Array<Communications.TransmitType> {
        return [
            PACKET_VERSION,
            _seq,
            valueOf(info.timerTime),
            valueOf(info.timerState),
            valueOf(info.currentHeartRate),
            valueOf(info.currentCadence),
            scaled(info.currentSpeed, 100),
            scaled(info.elapsedDistance, 1),
            valueOf(info.calories),
            _listener.ok,
            _listener.failed,
            _timedOut,
            _rower.state,
            _rower.notifications,
            _rower.badPackets,
            valueOf(_rower.strokeRateHalves),
            valueOf(_rower.strokeCount),
            valueOf(_rower.distance),
            valueOf(_rower.pace),
            valueOf(_rower.power),
            valueOf(_rower.energy),
            valueOf(_rower.elapsed),
            valueOf(_rower.machineStatus),
            _sportCode,
            scaled(info.energyExpenditure, 100),
            scaled(info.trainingEffect, 10)
        ].addAll(workoutStep());
    }

    // [routine, step, name hash, intensity, target type, target low, target
    // high, duration type, duration value] for the watch's current workout
    // step, or -1s outside a workout. The name hash is a fallback in case the
    // watch drops step notes; the phone hashes its step names the same way.
    // Targets and durations use the FIT enums; for a heart rate zone target
    // the watch gives the zone number as low and high (sometimes swapped).
    private function workoutStep() as Array<Communications.TransmitType> {
        var none = [-1, -1, -1, -1, -1, -1, -1, -1, -1] as Array<Communications.TransmitType>;
        if (!(Activity has :getCurrentWorkoutStep)) {
            return none;
        }
        var step = Activity.getCurrentWorkoutStep();
        if (step == null) {
            return none;
        }
        var routine = -1;
        var index = -1;
        var notes = step.notes;
        if (notes != null && notes.find(STEP_TAG) == 0) {
            var rest = notes.substring(STEP_TAG.length(), notes.length()) as String;
            var colon = rest.find(":");
            if (colon != null) {
                var r = rest.substring(0, colon);
                var i = rest.substring(colon + 1, rest.length());
                routine = r != null ? valueOf(r.toNumber()) : -1;
                index = i != null ? valueOf(i.toNumber()) : -1;
            }
        }
        var out = [routine, index, nameHash(step.name), valueOf(step.intensity)] as Array<Communications.TransmitType>;
        var detail = step.step;
        if (detail instanceof Activity.WorkoutIntervalStep) {
            detail = (detail as Activity.WorkoutIntervalStep).activeStep;
        }
        if (detail instanceof Activity.WorkoutStep) {
            var ws = detail as Activity.WorkoutStep;
            return out.addAll([valueOf(ws.targetType), roundOf(ws.targetValueLow), roundOf(ws.targetValueHigh),
                               valueOf(ws.durationType), roundOf(ws.durationValue)]);
        }
        return out.addAll([-1, -1, -1, -1, -1]);
    }

    private function roundOf(value as Numeric?) as Number {
        return value == null ? -1 : value.toFloat().toNumber();
    }

    private function nameHash(name as String?) as Number {
        if (name == null) {
            return -1;
        }
        var hash = 0;
        var chars = name.toCharArray();
        for (var i = 0; i < chars.size(); i += 1) {
            hash = (hash * 31 + chars[i].toNumber()) % NAME_HASH_MOD;
        }
        return hash;
    }

    // Rarely changes, so it goes out every 30 packets instead of in each one.
    private function buildProfilePacket() as Array<Communications.TransmitType> {
        var profile = UserProfile.getProfile();
        var settings = System.getDeviceSettings();
        var zones = UserProfile.getHeartRateZones(UserProfile.getCurrentSport());
        var packet = [
            PROFILE_PACKET,
            _seq,
            _sportCode,
            valueOf(profile.weight),
            valueOf(profile.height),
            valueOf(profile.birthYear),
            valueOf(profile.gender),
            // Few people set a resting rate, so fall back to the watch's measured one.
            valueOf(profile.restingHeartRate != null ? profile.restingHeartRate : profile.averageRestingHeartRate),
            settings.distanceUnits == System.UNIT_STATUTE ? 1 : 0
        ] as Array<Communications.TransmitType>;
        for (var i = 0; i < zones.size(); i += 1) {
            packet.add(zones[i]);
        }
        return packet;
    }

    private function valueOf(value as Number?) as Number {
        return value != null ? value : -1;
    }

    private function scaled(value as Numeric?, factor as Number) as Number {
        return value != null ? (value * factor).toNumber() : -1;
    }

    function onUpdate(dc as Dc) as Void {
        var background = getBackgroundColor();
        var foreground = background == Graphics.COLOR_BLACK ? Graphics.COLOR_WHITE : Graphics.COLOR_BLACK;
        dc.setColor(foreground, background);
        dc.clear();

        var now = System.getTimer();
        var lastOk = _listener.lastOkMs;
        var phoneLinked = lastOk != null && now - lastOk < LINK_FRESH_MS;
        var rowing = _sportCode == SPORT_CODE_ROWING;

        var font = Graphics.FONT_XTINY;
        var lineHeight = dc.getFontHeight(font);
        var rows = rowing ? 2 : 1;
        var y = (dc.getHeight() - rows * lineHeight) / 2;
        var x = dc.getWidth() / 2;

        drawLink(dc, x, y, lineHeight, foreground, "Phone", phoneLinked ? Graphics.COLOR_GREEN : Graphics.COLOR_ORANGE);
        if (rowing) {
            drawLink(dc, x, y + lineHeight, lineHeight, foreground, _rower.status(), _rower.isLive(now) ? Graphics.COLOR_GREEN : Graphics.COLOR_ORANGE);
        }
    }

    // The word carries the state too, so the indicator isn't color alone.
    private function drawLink(dc as Dc, x as Number, y as Number, lineHeight as Number, foreground as Number, label as String, color as Number) as Void {
        var font = Graphics.FONT_XTINY;
        var radius = lineHeight / 4;
        var textWidth = dc.getTextWidthInPixels(label, font);
        var left = x - (textWidth + radius * 4) / 2;

        dc.setColor(color, Graphics.COLOR_TRANSPARENT);
        dc.fillCircle(left + radius, y + lineHeight / 2, radius);
        dc.setColor(foreground, Graphics.COLOR_TRANSPARENT);
        dc.drawText(left + radius * 4, y, font, label, Graphics.TEXT_JUSTIFY_LEFT);
    }
}
