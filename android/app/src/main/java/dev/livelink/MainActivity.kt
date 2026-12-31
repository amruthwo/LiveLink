package dev.livelink

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.widget.Toast
import java.util.Locale
import java.util.concurrent.Executors
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.FrameLayout
import com.garmin.android.connectiq.ConnectIQ
import com.garmin.android.connectiq.IQApp
import com.garmin.android.connectiq.IQDevice

private const val WATCH_APP_ID = "25331fed061e487f89e6f72d066a2fde"
private const val PICK_BACKUP = 1
private const val PICK_RESTORE = 2

// Hosts the web dashboard, feeds it packets from the watch, and keeps workout
// history. The dashboard stays web code so another data source could replace this
// class later. Live data goes only to LiveLink TV on the home Wi-Fi (TvLink, run
// by LiveService so it keeps going with the screen off);
// nothing else leaves the phone unless a workout is exported by hand.
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private lateinit var connectIQ: ConnectIQ
    private var sdkReady = false
    private var dashboardReady = false
    private val watchApp = IQApp(WATCH_APP_ID)
    private lateinit var store: WorkoutStore
    private lateinit var progress: ProgressStore
    private lateinit var backup: Backup
    private val background = Executors.newSingleThreadExecutor()
    private var speech: TextToSpeech? = null
    private var speechReady = false
    // True while the dashboard has a screen to go back to, so back returns home
    // before it leaves the app.
    private var canGoBack = false
    private var backCallback: Any? = null
    @Volatile private var tvClients = 0

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        store = WorkoutStore(this)
        progress = ProgressStore(this)
        backup = Backup(this, store, progress)
        LiveService.onTvClients = { n ->
            runOnUiThread {
                if (n > tvClients) toast("LiveLink TV connected")
                tvClients = n
                notifyDashboard("LL.onTvChanged();")
            }
        }
        askForNotifications()
        LiveService.start(this)

        webView = WebView(this).apply {
            setBackgroundColor(Color.BLACK)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            addJavascriptInterface(Bridge(), "LiveLink")
            webViewClient = object : android.webkit.WebViewClient() {
                override fun onPageFinished(view: WebView, url: String) {
                    dashboardReady = true
                }

                // Web links, like the drawing credits, open in the browser
                // instead of replacing the dashboard.
                override fun shouldOverrideUrlLoading(view: WebView, request: android.webkit.WebResourceRequest): Boolean {
                    val uri = request.url
                    if (uri.scheme != "http" && uri.scheme != "https") return false
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                    return true
                }
            }
            loadUrl("file:///android_asset/dashboard/index.html")
        }
        // Padding the WebView itself doesn't move the page's fixed top and bottom
        // bars, so they slid under the status and gesture bars. Padding a
        // container shrinks the whole viewport instead.
        val container = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            addView(webView)
            setOnApplyWindowInsetsListener { view, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars())
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                insets
            }
        }
        setContentView(container)

        connectIQ = ConnectIQ.getInstance(this, ConnectIQ.IQConnectType.WIRELESS)
        connectIQ.initialize(this, true, sdkListener)
    }

    override fun onStart() {
        super.onStart()
        LiveService.appVisible = true
        LiveService.start(this)   // again, in case it stopped itself while idle
    }

    override fun onStop() {
        LiveService.appVisible = false
        super.onStop()
    }

    // The service's notification is the only sign the app keeps running with the
    // screen off. Without the permission it still runs, just without the notice.
    private fun askForNotifications() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED) return
        requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 3)
    }

    override fun onDestroy() {
        LiveService.onTvClients = null
        if (isFinishing) LiveService.stop(this)
        if (sdkReady) {
            connectIQ.unregisterAllForEvents()
            connectIQ.shutdown(this)
        }
        store.close()
        speech?.shutdown()
        background.shutdown()
        webView.destroy()
        super.onDestroy()
    }

    private val sdkListener = object : ConnectIQ.ConnectIQListener {
        override fun onSdkReady() {
            sdkReady = true
            connectToWatches()
        }

        override fun onInitializeError(status: ConnectIQ.IQSdkErrorStatus) {
            showStatus("Garmin Connect isn't available: $status")
        }

        override fun onSdkShutDown() {
            sdkReady = false
        }
    }

    private fun connectToWatches() {
        val known = connectIQ.knownDevices.orEmpty()
        if (known.isEmpty()) {
            showStatus("No watch found in Garmin Connect.")
            return
        }
        for (watch in known) {
            connectIQ.registerForDeviceEvents(watch) { device: IQDevice, status ->
                showStatus(describe(device, status))
            }
            connectIQ.registerForAppEvents(watch, watchApp, messageListener)
        }
    }

    private fun describe(device: IQDevice, status: IQDevice.IQDeviceStatus): String {
        val name = device.friendlyName?.takeIf { it.isNotBlank() } ?: "Your watch"
        return when (status) {
            IQDevice.IQDeviceStatus.CONNECTED -> "$name is connected."
            IQDevice.IQDeviceStatus.NOT_CONNECTED -> "$name isn't connected. Check Bluetooth and Garmin Connect."
            IQDevice.IQDeviceStatus.NOT_PAIRED -> "$name isn't paired with Garmin Connect."
            else -> "Looking for $name\u2026"
        }
    }

    private val messageListener = ConnectIQ.IQApplicationEventListener { _, _, message, status ->
        if (status == ConnectIQ.IQMessageStatus.SUCCESS) {
            parse(message)?.let(::onPacket)
        }
    }

    // The SDK hands over a transmitted array either flattened or as a single
    // nested list, depending on the message.
    private fun parse(message: List<Any?>): List<Int>? {
        val items = (message.singleOrNull() as? List<*>) ?: message
        return items.map { (it as? Number)?.toInt() ?: return null }.takeIf { it.isNotEmpty() }
    }

    private fun onPacket(packet: List<Int>) {
        store.record(packet)
        LiveService.send(packet)
        if (dashboardReady) webView.evaluateJavascript("LL.onPacket([${packet.joinToString(",")}]);", null)
    }

    private fun showStatus(text: String) {
        if (!dashboardReady) return
        val quoted = text.replace("\\", "\\\\").replace("'", "\\'")
        webView.evaluateJavascript("LL.onStatus('$quoted');", null)
    }

    private inner class Bridge {
        @JavascriptInterface
        fun listWorkouts(): String = store.list()

        @JavascriptInterface
        fun readWorkout(id: String): String = store.read(id).orEmpty()

        @JavascriptInterface
        fun deleteWorkout(id: String) = store.delete(id)

        @JavascriptInterface
        fun setStarred(id: String, starred: Boolean) = store.setStarred(id, starred)

        @JavascriptInterface
        fun shareCsv(fileName: String, text: String) {
            runOnUiThread { share(fileName, text) }
        }

        @JavascriptInterface
        fun setCanGoBack(value: Boolean) {
            runOnUiThread { updateBack(value) }
        }

        @JavascriptInterface
        fun loadProgress(): String = progress.load()

        @JavascriptInterface
        fun saveProgress(json: String) = progress.save(json)

        @JavascriptInterface
        fun speak(text: String) {
            runOnUiThread { say(text) }
        }

        @JavascriptInterface
        fun tvClients(): Int = tvClients

        @JavascriptInterface
        fun backupStatus(): String = backup.status()

        @JavascriptInterface
        fun chooseBackup() {
            runOnUiThread { pickBackup() }
        }

        @JavascriptInterface
        fun chooseRestore() {
            runOnUiThread { pickRestore() }
        }

        // Called after each workout is processed. Runs off the UI thread because
        // the file usually lives in Drive.
        @JavascriptInterface
        fun backupNow() {
            if (backup.location == null) return
            background.execute {
                backup.write()
                runOnUiThread { notifyDashboard("LL.onBackupChanged();") }
            }
        }
    }

    private fun notifyDashboard(script: String) {
        if (dashboardReady) webView.evaluateJavascript(script, null)
    }

    // Spoken cues duck whatever else is playing (an audiobook or music in the
    // earbuds) for the length of the phrase, then hand the audio back.
    private val cueAttributes = android.media.AudioAttributes.Builder()
        .setUsage(android.media.AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
        .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private val focusRequest by lazy {
        android.media.AudioFocusRequest.Builder(android.media.AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(cueAttributes)
            .build()
    }
    private val audioManager by lazy { getSystemService(android.media.AudioManager::class.java) }

    private fun say(text: String) {
        val tts = speech
        if (tts == null) {
            speech = TextToSpeech(this) { status ->
                speechReady = status == TextToSpeech.SUCCESS
                if (speechReady) {
                    speech?.language = Locale.getDefault()
                    speech?.setAudioAttributes(cueAttributes)
                    speech?.setOnUtteranceProgressListener(object : android.speech.tts.UtteranceProgressListener() {
                        override fun onStart(id: String?) {}
                        override fun onDone(id: String?) { releaseFocus() }
                        @Deprecated("Deprecated in Java")
                        override fun onError(id: String?) { releaseFocus() }
                    })
                    speakNow(text)
                }
            }
        } else if (speechReady) {
            speakNow(text)
        }
    }

    private fun speakNow(text: String) {
        audioManager.requestAudioFocus(focusRequest)
        speech?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "cue")
    }

    private fun releaseFocus() {
        if (speech?.isSpeaking != true) audioManager.abandonAudioFocusRequest(focusRequest)
    }


    private fun pickBackup() {
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "application/zip"
            putExtra(Intent.EXTRA_TITLE, "LiveLink backup.zip")
        }
        @Suppress("DEPRECATION")
        startActivityForResult(intent, PICK_BACKUP)
    }

    private fun pickRestore() {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
        }
        @Suppress("DEPRECATION")
        startActivityForResult(intent, PICK_RESTORE)
    }

    @Deprecated("Uses the platform Activity result API, which needs no AndroidX")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        val uri = data?.data
        if (resultCode != RESULT_OK || uri == null) return
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        when (requestCode) {
            PICK_BACKUP -> {
                contentResolver.takePersistableUriPermission(uri, flags)
                backup.setLocation(uri)
                background.execute {
                    val ok = backup.write()
                    runOnUiThread {
                        toast(if (ok) "Backed up" else "Backup failed")
                        notifyDashboard("LL.onBackupChanged();")
                    }
                }
            }
            PICK_RESTORE -> background.execute {
                val message = try {
                    store.close()
                    "Restored ${backup.restore(uri)} workouts"
                } catch (e: Exception) {
                    "Restore failed: ${e.message}"
                }
                runOnUiThread {
                    toast(message)
                    webView.reload()
                }
            }
        }
    }

    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    private fun share(fileName: String, text: String) {
        val file = ExportProvider.write(this, fileName, text)
        val uri = ExportProvider.uriFor(file)
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/csv"
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_TITLE, fileName)
            clipData = ClipData.newRawUri(fileName, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivity(Intent.createChooser(send, "Export workout"))
    }

    private fun goBackInDashboard() {
        webView.evaluateJavascript("LL.back();", null)
    }

    private fun updateBack(value: Boolean) {
        canGoBack = value
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val dispatcher = onBackInvokedDispatcher
        (backCallback as? OnBackInvokedCallback)?.let(dispatcher::unregisterOnBackInvokedCallback)
        backCallback = null
        if (value) {
            val callback = OnBackInvokedCallback { goBackInDashboard() }
            dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback)
            backCallback = callback
        }
    }

    // Android 12 and older, which don't have OnBackInvokedDispatcher.
    @Deprecated("Replaced by OnBackInvokedCallback on Android 13 and later")
    override fun onBackPressed() {
        if (canGoBack) goBackInDashboard() else super.onBackPressed()
    }
}
