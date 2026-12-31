import Toybox.Application;
import Toybox.BluetoothLowEnergy;
import Toybox.Lang;
import Toybox.WatchUi;

class LiveLinkApp extends Application.AppBase {

    private var _rower as RowerLink?;

    function initialize() {
        AppBase.initialize();
    }

    function onStart(state as Dictionary?) as Void {
        _rower = new RowerLink();
        BluetoothLowEnergy.setDelegate(_rower as RowerLink);
    }

    function onStop(state as Dictionary?) as Void {
        if (_rower != null) {
            (_rower as RowerLink).shutdown();
        }
        _rower = null;
    }

    function getInitialView() as [Views] or [Views, InputDelegates] {
        return [ new LiveLinkField(_rower as RowerLink) ];
    }
}
