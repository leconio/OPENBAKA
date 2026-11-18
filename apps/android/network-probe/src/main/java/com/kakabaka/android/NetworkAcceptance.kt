package com.kakabaka.android

import android.app.Instrumentation
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Bundle
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.URL
import javax.net.ssl.HttpsURLConnection

/** Standalone acceptance APK; instrumentation must not stop the production VPN. */
class NetworkAcceptance : Instrumentation() {
    private lateinit var arguments: Bundle
    override fun onCreate(arguments: Bundle?) { super.onCreate(arguments); this.arguments = arguments ?: Bundle(); start() }
    override fun onStart() {
        val result = JSONObject()
        try {
            val cm = targetContext.getSystemService(ConnectivityManager::class.java)
            val capabilities = cm.getNetworkCapabilities(cm.activeNetwork)
            result.put("vpnDefault", capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true)
            result.put("validated", capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true)
            val ipEndpoint = arguments.getString("egress")
            if (ipEndpoint != null) {
                check(result.getBoolean("vpnDefault")) { "VPN is not the default Android network" }
                val url = URL(ipEndpoint)
                check(url.protocol == "https") { "Expected an HTTPS egress endpoint" }
                // Measure the OS/VPN path without inheriting an HTTP proxy
                // configured on the phone's current Wi-Fi network.
                val connection = url.openConnection(Proxy.NO_PROXY) as HttpsURLConnection
                try {
                    connection.connectTimeout = 12000
                    connection.readTimeout = 12000
                    check(connection.responseCode == 200)
                    val address = connection.inputStream.bufferedReader().use { it.readText() }
                        .lineSequence().firstOrNull { it.startsWith("ip=") }?.substringAfter("ip=")
                    check(address?.matches(Regex("(?:[0-9]{1,3}\\.){3}[0-9]{1,3}")) == true) {
                        "Egress endpoint did not return an IPv4 address"
                    }
                    result.put("publicIp", address).put("passed", true)
                } finally {
                    connection.disconnect()
                }
                finish(0, Bundle().apply { putString("network", result.toString()) })
                return
            }
            val host = arguments.getString("host") ?: error("host is required")
            val tcpPort = arguments.getString("tcpPort")!!.toInt()
            val nonce = arguments.getString("nonce") ?: "kaka-probe"
            Socket().use { socket ->
                socket.connect(InetSocketAddress(host, tcpPort), 12000); socket.soTimeout = 12000
                socket.getOutputStream().write("GET /probe/$nonce HTTP/1.1\r\nHost: $host\r\nConnection: close\r\n\r\n".toByteArray())
                val answer = socket.getInputStream().bufferedReader().readText()
                check(answer.contains("KAKA_NETWORK_ACCEPTANCE $nonce")) { "TCP response did not match" }
                result.put("tcp", true)
            }
            val udpPort = arguments.getString("udpPort")!!.toInt()
            var udpReply = false
            DatagramSocket().use { socket ->
                socket.soTimeout = 4000
                val payload = nonce.toByteArray()
                socket.send(DatagramPacket(payload, payload.size, InetAddress.getByName(host), udpPort))
                val packet = DatagramPacket(ByteArray(2048), 2048)
                try { socket.receive(packet); udpReply = String(packet.data, 0, packet.length) == nonce }
                catch (_: java.net.SocketTimeoutException) { /* A deliberate blocked-UDP test is supported. */ }
            }
            result.put("udp", udpReply)
            check(udpReply == (arguments.getString("expectUDP", "true") == "true")) { "Unexpected UDP result" }
            if (arguments.getString("internet", "false") == "true") {
                check(InetAddress.getAllByName("example.com").isNotEmpty()) { "DNS lookup failed" }
                result.put("dns", true)
                val connection = URL("https://example.com/").openConnection() as HttpsURLConnection
                connection.connectTimeout = 15000; connection.readTimeout = 15000
                try { check(connection.responseCode == 200); result.put("https", true) } finally { connection.disconnect() }
            }
            check(result.getBoolean("vpnDefault")) { "VPN is not the default Android network" }
            result.put("passed", true)
            finish(0, Bundle().apply { putString("network", result.toString()) })
        } catch (error: Exception) {
            result.put("passed", false).put("error", error.javaClass.simpleName + ": " + error.message)
            finish(1, Bundle().apply { putString("network", result.toString()) })
        }
    }
}
