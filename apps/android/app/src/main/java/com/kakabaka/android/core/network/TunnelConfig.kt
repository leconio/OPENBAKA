package com.kakabaka.android.core.network

import android.content.Context
import android.content.Intent

data class TunnelConfig(val socket: String, val token: String, val route: String) {
    init {
        require(socket.matches(Regex("kakabaka\\.network\\.[a-f0-9]{16}")))
        require(token.matches(Regex("[a-f0-9]{64}")))
        require(route in setOf("direct", "http", "socks5"))
    }
    fun save(context: Context) {
        context.getSharedPreferences("network", Context.MODE_PRIVATE).edit()
            .putString("socket", socket).putString("token", token).putString("route", route).apply()
    }
    fun putInto(intent: Intent): Intent = intent.putExtra("socket", socket)
        .putExtra("token", token).putExtra("route", route)
    companion object {
        fun from(intent: Intent): TunnelConfig? = runCatching {
            TunnelConfig(intent.getStringExtra("socket") ?: "", intent.getStringExtra("token") ?: "",
                intent.getStringExtra("route") ?: "direct")
        }.getOrNull()
        fun load(context: Context): TunnelConfig? {
            val prefs = context.getSharedPreferences("network", Context.MODE_PRIVATE)
            return runCatching { TunnelConfig(prefs.getString("socket", "")!!,
                prefs.getString("token", "")!!, prefs.getString("route", "direct")!!) }.getOrNull()
        }
    }
}
