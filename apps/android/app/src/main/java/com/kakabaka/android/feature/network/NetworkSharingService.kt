package com.kakabaka.android.feature.network

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.net.ConnectivityManager
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.net.VpnService
import android.os.ParcelFileDescriptor
import com.kakabaka.android.MainActivity
import com.kakabaka.android.R
import com.kakabaka.android.core.network.PacketFraming
import com.kakabaka.android.core.network.TunnelConfig
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.Executors

class NetworkSharingService : VpnService() {
    private class Tunnel(val config: TunnelConfig) {
        @Volatile var stopped = false
        @Volatile var socket: LocalSocket? = null
        @Volatile var vpn: ParcelFileDescriptor? = null

        fun stop() {
            stopped = true
            runCatching { socket?.close() }
            runCatching { vpn?.close() }
        }
    }

    private val worker = Executors.newSingleThreadExecutor { Thread(it, "kakabaka-network") }
    private var tunnel: Tunnel? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val config = intent?.let(TunnelConfig::from) ?: run { stopSelf(); return START_NOT_STICKY }
        if (tunnel?.config == config) return START_NOT_STICKY
        tunnel?.stop()
        config.save(this)
        NetworkState.running = true
        NetworkState.route = config.route
        update(R.string.network_connecting)
        val next = Tunnel(config)
        tunnel = next
        worker.execute {
            try {
                runTunnel(next)
            } catch (_: InterruptedException) {
                // Service shutdown interrupted this worker.
            }
        }
        return START_NOT_STICKY
    }
    private fun update(message: Int) {
        NetworkState.message = message
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("network", getString(R.string.network_channel), NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(this, "network").setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle(getString(R.string.network_notification)).setContentText(getString(message))
            .setContentIntent(open).setOngoing(true).build()
        startForeground(1, notification)
    }
    private fun establish(): ParcelFileDescriptor {
        val descriptor = Builder().setSession(getString(R.string.app_name)).setMtu(1500)
            .addAddress("10.203.0.2", 32).addAddress("fd42:4b41::2", 128)
            .addRoute("0.0.0.0", 0).addRoute("::", 0)
            // ADB, scrcpy and MobileCLI share the shell UID. Keep their TCP/IP
            // control traffic on its original network, outside the data VPN.
            // The companion's own control connections must also stay outside.
            // The reverse tunnel connects to a local Unix socket.
            .addDisallowedApplication("com.android.shell")
            .addDisallowedApplication(packageName)
            .addDnsServer("10.203.0.1").setBlocking(true)
            .apply { if (android.os.Build.VERSION.SDK_INT >= 29) setMetered(false) }
            .establish() ?: throw IOException("VPN permission revoked")
        // USB ADB uses a local socket and has no Wi-Fi/cellular Network. As in
        // gnirehtet, name the established VPN so apps observe an available network.
        val cm = getSystemService(ConnectivityManager::class.java)
        @Suppress("DEPRECATION")
        val network = cm.allNetworks.firstOrNull { candidate ->
            cm.getLinkProperties(candidate)?.linkAddresses?.any { it.address.hostAddress == "10.203.0.2" } == true
        }
        if (network != null) setUnderlyingNetworks(arrayOf(network))
        return descriptor
    }
    private fun runTunnel(tunnel: Tunnel) {
        val config = tunnel.config
        var retry = 500L
        while (!tunnel.stopped) {
            var sender: Thread? = null
            var descriptor: ParcelFileDescriptor? = null
            try {
                val connection = LocalSocket().also { tunnel.socket = it }
                if (tunnel.stopped) break
                connection.connect(LocalSocketAddress(config.socket, LocalSocketAddress.Namespace.ABSTRACT))
                connection.soTimeout = 10000
                val input = DataInputStream(connection.inputStream)
                val output = DataOutputStream(connection.outputStream)
                output.writeBytes("KNET" + config.token); output.flush()
                val answer = ByteArray(4); input.readFully(answer)
                if (!answer.contentEquals("OKAY".toByteArray(Charsets.US_ASCII))) throw IOException("Pairing failed")
                connection.soTimeout = 0
                if (tunnel.stopped) break
                descriptor = establish()
                tunnel.vpn = descriptor
                if (tunnel.stopped) break
                output.writeBytes("RDY!"); output.flush()
                val tunIn = FileInputStream(descriptor.fileDescriptor)
                val tunOut = FileOutputStream(descriptor.fileDescriptor)
                update(R.string.network_connected)
                retry = 500L
                sender = Thread({
                    try {
                        val packet = ByteArray(PacketFraming.MAX_PACKET)
                        while (!tunnel.stopped) {
                            val size = tunIn.read(packet)
                            if (size < 0) break
                            if (size >= 20) PacketFraming.write(output, packet, size)
                        }
                    } catch (_: IOException) { /* Both directions are closed below. */ }
                    finally { runCatching { connection.close() } }
                }, "kakabaka-tun-upload").also { it.start() }
                while (!tunnel.stopped) tunOut.write(PacketFraming.read(input))
            } catch (_: InterruptedException) {
                break
            } catch (_: IOException) {
                if (!tunnel.stopped) update(R.string.network_waiting)
            } catch (_: Exception) {
                if (!tunnel.stopped) update(R.string.network_failed)
            } finally {
                runCatching { tunnel.socket?.close() }; tunnel.socket = null
                runCatching { descriptor?.close() }; tunnel.vpn = null
                sender?.interrupt()
                try {
                    sender?.join(1500)
                } catch (_: InterruptedException) {
                    break
                }
            }
            if (!tunnel.stopped) {
                try { Thread.sleep(retry) } catch (_: InterruptedException) { break }
                retry = (retry * 2).coerceAtMost(5000)
            }
        }
    }
    override fun onRevoke() { stopSelf(); super.onRevoke() }
    override fun onDestroy() {
        tunnel?.stop()
        tunnel = null
        worker.shutdownNow()
        NetworkState.running = false
        NetworkState.message = R.string.network_idle
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}
