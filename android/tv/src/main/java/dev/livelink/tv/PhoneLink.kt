// SPDX-License-Identifier: GPL-3.0-or-later
package dev.livelink.tv

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Handler
import android.os.Looper
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.Executors

// Finds the LiveLink phone app on the Wi-Fi (an _livelink._tcp service), connects,
// and hands each line it sends to [deliver]. The first phone it connects to is
// remembered and preferred from then on. Reconnects by itself if the link drops.
class PhoneLink(context: Context, private val deliver: (String) -> Unit) {
    private val nsd = context.getSystemService(NsdManager::class.java)
    private val prefs = context.getSharedPreferences("link", Context.MODE_PRIVATE)
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private val found = LinkedHashMap<String, NsdServiceInfo>()
    @Volatile private var socket: Socket? = null
    @Volatile private var connecting = false
    @Volatile private var stopped = false
    private var discovering = false
    private var discovery: NsdManager.DiscoveryListener? = null

    fun start() {
        stopped = false
        status("searching", null)
        discover()
    }

    fun stop() {
        stopped = true
        stopDiscovery()
        runCatching { socket?.close() }
        io.shutdownNow()
    }

    private fun discover() {
        if (discovering || stopped) return
        discovering = true
        // A fresh listener each time: NSD refuses one that is still registered,
        // and stopping discovery finishes asynchronously.
        val listener = newDiscovery()
        discovery = listener
        runCatching { nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener) }
            .onFailure { discovering = false; discovery = null; retry() }
    }

    private fun stopDiscovery() {
        discovery?.let { runCatching { nsd.stopServiceDiscovery(it) } }
        discovery = null
        discovering = false
    }

    private fun newDiscovery() = object : NsdManager.DiscoveryListener {
        override fun onDiscoveryStarted(type: String) {}
        override fun onDiscoveryStopped(type: String) {}
        override fun onStartDiscoveryFailed(type: String, code: Int) { main.post { discovering = false; discovery = null; retry() } }
        override fun onStopDiscoveryFailed(type: String, code: Int) {}
        override fun onServiceLost(info: NsdServiceInfo) { main.post { found.remove(info.serviceName) } }
        override fun onServiceFound(info: NsdServiceInfo) {
            main.post {
                found[info.serviceName] = info
                pick()
            }
        }
    }

    // Prefer the remembered phone; otherwise take the first one seen.
    private fun pick() {
        if (connecting || socket != null || stopped) return
        val remembered = prefs.getString("phone", null)
        val info = found[remembered] ?: found.values.firstOrNull() ?: return
        connecting = true
        @Suppress("DEPRECATION")
        nsd.resolveService(info, object : NsdManager.ResolveListener {
            override fun onResolveFailed(info: NsdServiceInfo, code: Int) {
                connecting = false
                retry()
            }

            override fun onServiceResolved(info: NsdServiceInfo) {
                @Suppress("DEPRECATION")
                val host = info.host ?: run { connecting = false; retry(); return }
                io.execute { connect(info.serviceName, InetSocketAddress(host, info.port)) }
            }
        })
    }

    private fun connect(name: String, address: InetSocketAddress) {
        try {
            val s = Socket()
            s.connect(address, 5000)
            s.soTimeout = 10000   // the phone pings every 3 s
            s.tcpNoDelay = true
            socket = s
            connecting = false
            prefs.edit().putString("phone", name).apply()
            val reader = BufferedReader(InputStreamReader(s.getInputStream(), Charsets.UTF_8))
            status("connected", name.removePrefix("LiveLink ").trim())
            while (!stopped) {
                val line = reader.readLine() ?: break
                if (line.length < 4096) deliver(line)
            }
        } catch (_: Exception) {
            // Fall through to reconnect.
        }
        runCatching { socket?.close() }
        socket = null
        connecting = false
        if (!stopped) {
            status("searching", null)
            retry()
        }
    }

    // Restart discovery after a short wait: the phone may have changed port.
    private fun retry() {
        main.postDelayed({
            if (stopped || socket != null || connecting) return@postDelayed
            stopDiscovery()
            found.clear()
            discover()
        }, 3000)
    }

    @Volatile private var lastStatus: String? = null

    private fun status(state: String, name: String?) {
        val n = name?.replace("\\", "")?.replace("\"", "")
        val line = "{\"t\":\"link\",\"state\":\"$state\"${if (n != null) ",\"name\":\"$n\"" else ""}}"
        lastStatus = line
        deliver(line)
    }

    // A freshly loaded page (say, after switching ride worlds) hears the link state again.
    fun replay() { lastStatus?.let(deliver) }

    companion object {
        private const val SERVICE_TYPE = "_livelink._tcp."
    }
}
