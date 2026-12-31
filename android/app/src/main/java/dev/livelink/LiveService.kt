// SPDX-License-Identifier: GPL-3.0-or-later
package dev.livelink

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock

// Keeps LiveLink running with the phone screen off. While the activity is open
// this foreground service holds the process at foreground priority (so Android
// doesn't freeze it), keeps the CPU and Wi-Fi awake, and owns the TV link, so
// watch packets keep reaching the phone's history, its spoken cues and the TV.
// It stops when the app is closed, or after a quiet spell with the app in the
// background and no watch packets.
class LiveService : Service() {
    private var wake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null
    private var multicast: WifiManager.MulticastLock? = null
    private val handler = Handler(Looper.getMainLooper())

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        wake = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LiveLink:live").apply { acquire() }
        val wm = applicationContext.getSystemService(WifiManager::class.java)
        @Suppress("DEPRECATION")
        wifi = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "LiveLink:tv").apply { acquire() }
        multicast = wm.createMulticastLock("LiveLink:nsd").apply { setReferenceCounted(false); acquire() }
        lastActivity = SystemClock.elapsedRealtime()
        tvLink = TvLink(this) { n -> onTvClients?.invoke(n) }.also { it.start() }
        running = true
        handler.postDelayed(idleCheck, IDLE_CHECK_MS)
    }

    // Each start request must be answered with startForeground, even when the
    // service is already running.
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        running = false
        handler.removeCallbacksAndMessages(null)
        tvLink?.stop()
        tvLink = null
        runCatching { multicast?.release() }
        runCatching { wifi?.release() }
        runCatching { wake?.release() }
        super.onDestroy()
    }

    // With the app in the background and the watch quiet for a while, nobody is
    // riding: let the phone sleep. Opening the app starts the service again.
    private val idleCheck = object : Runnable {
        override fun run() {
            val quiet = SystemClock.elapsedRealtime() - lastActivity
            if (!appVisible && quiet > IDLE_STOP_MS) stopSelf() else handler.postDelayed(this, IDLE_CHECK_MS)
        }
    }

    private fun notification(): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL, "Live workout", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Shown while LiveLink keeps your workout going with the screen off"
                setShowBadge(false)
            }
        )
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("LiveLink is live")
            .setContentText("Following your watch, and sharing with LiveLink TV on your Wi-Fi")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val CHANNEL = "live"
        private const val NOTIFICATION_ID = 1
        private const val IDLE_CHECK_MS = 60_000L
        private const val IDLE_STOP_MS = 15 * 60_000L

        @Volatile var tvLink: TvLink? = null
            private set
        @Volatile var running = false
            private set
        @Volatile var appVisible = false
        @Volatile private var lastActivity = 0L
        var onTvClients: ((Int) -> Unit)? = null

        fun start(context: Context) {
            context.startForegroundService(Intent(context, LiveService::class.java))
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, LiveService::class.java))
        }

        // Every watch packet passes through here on its way to the TV.
        fun send(packet: List<Int>) {
            lastActivity = SystemClock.elapsedRealtime()
            tvLink?.send(packet)
        }
    }
}
