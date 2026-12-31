// SPDX-License-Identifier: GPL-3.0-or-later
package dev.livelink

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import java.io.BufferedWriter
import java.io.IOException
import java.io.OutputStreamWriter
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

// Shares the live workout with LiveLink TV on the same Wi-Fi. The phone announces
// a _livelink._tcp service; the TV finds it, connects, and receives every watch
// packet as one line of JSON. Data only flows phone -> TV, nothing leaves the
// home network. LiveService runs it, so it carries on with the screen off.
class TvLink(private val context: Context, private val onClients: (Int) -> Unit) {
    private val nsd = context.getSystemService(NsdManager::class.java)
    private val pool = Executors.newCachedThreadPool()
    private val pinger = Executors.newSingleThreadScheduledExecutor()
    private val clients = CopyOnWriteArrayList<Client>()
    @Volatile private var server: ServerSocket? = null
    @Volatile private var lastPacket: String? = null
    @Volatile private var lastProfile: String? = null
    private var registration: NsdManager.RegistrationListener? = null

    fun start() {
        pool.execute {
            try {
                val socket = ServerSocket(0)
                server = socket
                register(socket.localPort)
                while (!socket.isClosed) {
                    val s = socket.accept()
                    s.tcpNoDelay = true
                    val client = Client(s)
                    clients.add(client)
                    client.offer(hello())
                    lastProfile?.let(client::offer)
                    lastPacket?.let(client::offer)
                    onClients(clients.size)
                }
            } catch (_: IOException) {
                // Closed by stop().
            }
        }
        // A heartbeat lets the TV tell "no workout yet" from "link lost".
        pinger.scheduleWithFixedDelay({ broadcast("{\"t\":\"ping\"}") }, 3, 3, TimeUnit.SECONDS)
    }

    fun send(packet: List<Int>) {
        val line = "{\"t\":\"pkt\",\"p\":[${packet.joinToString(",")}]}"
        if (packet.firstOrNull() == PROFILE_PACKET) lastProfile = line else lastPacket = line
        broadcast(line)
    }

    fun stop() {
        registration?.let { runCatching { nsd.unregisterService(it) } }
        registration = null
        runCatching { server?.close() }
        clients.forEach { it.close() }
        clients.clear()
        pinger.shutdownNow()
        pool.shutdownNow()
    }

    private fun broadcast(line: String) = clients.forEach { it.offer(line) }

    private fun hello(): String {
        val name = Build.MODEL.replace("\\", "").replace("\"", "")
        return "{\"t\":\"hello\",\"name\":\"$name\",\"v\":1}"
    }

    private fun register(port: Int) {
        val info = NsdServiceInfo().apply {
            serviceName = "LiveLink ${Build.MODEL}"
            serviceType = SERVICE_TYPE
            setPort(port)
        }
        val listener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(info: NsdServiceInfo) {}
            override fun onRegistrationFailed(info: NsdServiceInfo, code: Int) {}
            override fun onServiceUnregistered(info: NsdServiceInfo) {}
            override fun onUnregistrationFailed(info: NsdServiceInfo, code: Int) {}
        }
        registration = listener
        nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
    }

    private inner class Client(private val socket: Socket) {
        private val queue = LinkedBlockingQueue<String>(64)
        private val out = BufferedWriter(OutputStreamWriter(socket.getOutputStream(), Charsets.UTF_8))

        init {
            pool.execute {
                try {
                    while (true) {
                        val line = queue.take()
                        out.write(line); out.write("\n"); out.flush()
                    }
                } catch (_: Exception) {
                    close()
                }
            }
        }

        // Drops the oldest line rather than block the watch link on a slow TV.
        fun offer(line: String) {
            if (!queue.offer(line)) { queue.poll(); queue.offer(line) }
        }

        fun close() {
            runCatching { socket.close() }
            if (clients.remove(this)) onClients(clients.size)
        }
    }

    companion object {
        const val SERVICE_TYPE = "_livelink._tcp."
        private const val PROFILE_PACKET = 200
    }
}
