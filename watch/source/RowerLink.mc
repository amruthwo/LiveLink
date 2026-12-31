import Toybox.BluetoothLowEnergy;
import Toybox.Lang;
import Toybox.System;

// Standard Fitness Machine Service. The H-187 confirms these via nRF Connect.
module RowerProfile {

    const SERVICE_UUID = BluetoothLowEnergy.stringToUuid("00001826-0000-1000-8000-00805f9b34fb");
    const ROWER_DATA_UUID = BluetoothLowEnergy.stringToUuid("00002ad1-0000-1000-8000-00805f9b34fb");
    const MACHINE_STATUS_UUID = BluetoothLowEnergy.stringToUuid("00002ada-0000-1000-8000-00805f9b34fb");

    const NAME_PREFIX = "H-187";

    function registerProfile() as Void {
        BluetoothLowEnergy.registerProfile({
            :uuid => SERVICE_UUID,
            :characteristics => [
                { :uuid => ROWER_DATA_UUID, :descriptors => [BluetoothLowEnergy.cccdUuid()] },
                { :uuid => MACHINE_STATUS_UUID, :descriptors => [BluetoothLowEnergy.cccdUuid()] }
            ]
        });
    }
}

const ROWER_OFF = 0;
const ROWER_SCANNING = 1;
const ROWER_CONNECTING = 2;
const ROWER_SUBSCRIBING = 3;
const ROWER_STREAMING = 4;
const ROWER_NO_SERVICE = 5;

// Rower Data flag bits, per the FTMS spec. Each set bit adds fields in this
// order. Bit 0 is inverted: clear means stroke rate and count are present.
const FLAG_MORE_DATA = 0x0001;
const FLAG_AVERAGE_STROKE_RATE = 0x0002;
const FLAG_TOTAL_DISTANCE = 0x0004;
const FLAG_PACE = 0x0008;
const FLAG_AVERAGE_PACE = 0x0010;
const FLAG_POWER = 0x0020;
const FLAG_AVERAGE_POWER = 0x0040;
const FLAG_RESISTANCE = 0x0080;
const FLAG_ENERGY = 0x0100;
const FLAG_HEART_RATE = 0x0200;
const FLAG_METABOLIC = 0x0400;
const FLAG_ELAPSED = 0x0800;
const FLAG_REMAINING = 0x1000;

// Holds the rower's only BLE connection: it accepts one client and stops
// advertising, so the phone and ArduRower-IQ can't connect while this does.
// The rower alternates two packets each second (0x00FE and 0x0900), which is
// why every field keeps its last value instead of being cleared per packet.
class RowerLink extends BluetoothLowEnergy.BleDelegate {

    var state as Number = ROWER_OFF;
    var notifications as Number = 0;
    var badPackets as Number = 0;

    var strokeRateHalves as Number?;
    var strokeCount as Number?;
    var distance as Number?;
    var pace as Number?;
    var power as Number?;
    var energy as Number?;
    var elapsed as Number?;
    var machineStatus as Number?;

    private var _lastDataMs as Number?;
    private var _device as Device?;
    private var _pendingCccdChars as Array<Characteristic> = [];

    function initialize() {
        BleDelegate.initialize();
    }

    function start() as Void {
        RowerProfile.registerProfile();
        startScan();
    }

    private function startScan() as Void {
        state = ROWER_SCANNING;
        BluetoothLowEnergy.setScanState(BluetoothLowEnergy.SCAN_STATE_SCANNING);
    }

    function status() as String {
        switch (state) {
            case ROWER_SCANNING: return "Scanning";
            case ROWER_CONNECTING:
            case ROWER_SUBSCRIBING: return "Connecting";
            case ROWER_STREAMING: return "Rower";
            case ROWER_NO_SERVICE: return "No FTMS";
        }
        return "Waiting";
    }

    function isLive(now as Number) as Boolean {
        var last = _lastDataMs;
        return state == ROWER_STREAMING && last != null && now - last < LINK_FRESH_MS;
    }

    // BleDelegate callbacks

    function onScanResults(scanResults as Iterator) as Void {
        for (var result = scanResults.next(); result != null; result = scanResults.next()) {
            if (!(result instanceof ScanResult)) {
                continue;
            }
            var name = result.getDeviceName();
            if ((name != null && name.find(RowerProfile.NAME_PREFIX) == 0) || advertisesFtms(result)) {
                BluetoothLowEnergy.setScanState(BluetoothLowEnergy.SCAN_STATE_OFF);
                state = ROWER_CONNECTING;
                _device = BluetoothLowEnergy.pairDevice(result);
                return;
            }
        }
    }

    function onConnectedStateChanged(device as Device, connectionState as BluetoothLowEnergy.ConnectionState) as Void {
        if (!device.equals(_device)) {
            return;
        }
        if (connectionState == BluetoothLowEnergy.CONNECTION_STATE_CONNECTED) {
            subscribe(device);
        } else {
            _device = null;
            _pendingCccdChars = [];
            startScan();
        }
    }

    function onDescriptorWrite(descriptor as Descriptor, status as Status) as Void {
        if (_pendingCccdChars.size() > 0) {
            _pendingCccdChars = _pendingCccdChars.slice(1, _pendingCccdChars.size());
        }
        activateNextCccd();
    }

    function onCharacteristicChanged(characteristic as Characteristic, value as ByteArray) as Void {
        var uuid = characteristic.getUuid();
        if (uuid.equals(RowerProfile.ROWER_DATA_UUID)) {
            notifications += 1;
            _lastDataMs = System.getTimer();
            if (!decodeRowerData(value)) {
                badPackets += 1;
            }
        } else if (uuid.equals(RowerProfile.MACHINE_STATUS_UUID) && value.size() > 0) {
            machineStatus = value[0];
        }
    }

    // Connection setup. CCCD writes have to happen one at a time.

    private function subscribe(device as Device) as Void {
        var service = device.getService(RowerProfile.SERVICE_UUID);
        if (service == null) {
            state = ROWER_NO_SERVICE;
            return;
        }

        _pendingCccdChars = [];
        addIfPresent(service, RowerProfile.ROWER_DATA_UUID);
        addIfPresent(service, RowerProfile.MACHINE_STATUS_UUID);
        state = ROWER_SUBSCRIBING;
        activateNextCccd();
    }

    private function addIfPresent(service as Service, uuid as Uuid) as Void {
        var characteristic = service.getCharacteristic(uuid);
        if (characteristic != null) {
            _pendingCccdChars = _pendingCccdChars.add(characteristic);
        }
    }

    private function activateNextCccd() as Void {
        if (_pendingCccdChars.size() == 0) {
            state = ROWER_STREAMING;
            return;
        }

        var cccd = _pendingCccdChars[0].getDescriptor(BluetoothLowEnergy.cccdUuid());
        if (cccd != null) {
            cccd.requestWrite([0x01, 0x00]b);
        } else {
            _pendingCccdChars = _pendingCccdChars.slice(1, _pendingCccdChars.size());
            activateNextCccd();
        }
    }

    // Releases the rower for ArduRower-IQ or the phone. _device is cleared
    // first because unpairDevice() can trigger onConnectedStateChanged, which
    // would otherwise start scanning again.
    function shutdown() as Void {
        var device = _device;
        BluetoothLowEnergy.setScanState(BluetoothLowEnergy.SCAN_STATE_OFF);
        _device = null;
        _pendingCccdChars = [];
        state = ROWER_OFF;
        if (device != null) {
            BluetoothLowEnergy.unpairDevice(device as Device);
        }
    }

    private function advertisesFtms(result as ScanResult) as Boolean {
        var uuids = result.getServiceUuids();
        for (var uuid = uuids.next(); uuid != null; uuid = uuids.next()) {
            if (uuid.equals(RowerProfile.SERVICE_UUID)) {
                return true;
            }
        }
        return false;
    }

    // Returns false on a packet shorter than its flags promise, leaving the
    // fields decoded so far in place.
    private function decodeRowerData(b as ByteArray) as Boolean {
        if (b.size() < 2) {
            return false;
        }
        var flags = u16(b, 0);
        var i = 2;

        if ((flags & FLAG_MORE_DATA) == 0) {
            if (i + 3 > b.size()) { return false; }
            strokeRateHalves = b[i];
            strokeCount = u16(b, i + 1);
            i += 3;
        }
        if ((flags & FLAG_AVERAGE_STROKE_RATE) != 0) {
            i += 1;
        }
        if ((flags & FLAG_TOTAL_DISTANCE) != 0) {
            if (i + 3 > b.size()) { return false; }
            distance = u16(b, i) | (b[i + 2] << 16);
            i += 3;
        }
        if ((flags & FLAG_PACE) != 0) {
            if (i + 2 > b.size()) { return false; }
            pace = u16(b, i);
            i += 2;
        }
        if ((flags & FLAG_AVERAGE_PACE) != 0) {
            i += 2;
        }
        if ((flags & FLAG_POWER) != 0) {
            if (i + 2 > b.size()) { return false; }
            power = u16(b, i);
            if (power > 32767) {
                power -= 65536;
            }
            i += 2;
        }
        if ((flags & FLAG_AVERAGE_POWER) != 0) {
            i += 2;
        }
        if ((flags & FLAG_RESISTANCE) != 0) {
            i += 2;
        }
        if ((flags & FLAG_ENERGY) != 0) {
            if (i + 5 > b.size()) { return false; }
            energy = u16(b, i);
            i += 5;
        }
        if ((flags & FLAG_HEART_RATE) != 0) {
            i += 1;
        }
        if ((flags & FLAG_METABOLIC) != 0) {
            i += 1;
        }
        if ((flags & FLAG_ELAPSED) != 0) {
            if (i + 2 > b.size()) { return false; }
            elapsed = u16(b, i);
            i += 2;
        }
        if ((flags & FLAG_REMAINING) != 0) {
            i += 2;
        }
        return i <= b.size();
    }

    private function u16(b as ByteArray, offset as Number) as Number {
        return b[offset] | (b[offset + 1] << 8);
    }
}
