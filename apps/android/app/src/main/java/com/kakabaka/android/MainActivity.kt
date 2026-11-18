package com.kakabaka.android

import androidx.appcompat.app.AppCompatActivity
import com.google.android.material.button.MaterialButton
import com.google.android.material.textview.MaterialTextView
import android.content.Intent
import android.net.VpnService
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.kakabaka.android.core.network.TunnelConfig
import com.kakabaka.android.feature.network.NetworkSharingService
import com.kakabaka.android.feature.network.NetworkState

/** Application shell. New phone features belong beside feature/network. */
class MainActivity : AppCompatActivity() {
    private lateinit var status: TextView
    private lateinit var setup: TextView
    private lateinit var route: TextView
    private lateinit var udp: TextView
    private lateinit var action: Button
    private val handler = Handler(Looper.getMainLooper())
    private val refresh = object : Runnable {
        override fun run() {
            status.setText(NetworkState.message)
            action.setText(if (NetworkState.running) R.string.network_stop else R.string.network_connect)
            action.isEnabled = NetworkState.running || TunnelConfig.load(this@MainActivity) != null
            val config = TunnelConfig.load(this@MainActivity)
            setup.visibility = if (config == null) View.VISIBLE else View.GONE
            route.visibility = if (config == null) View.GONE else View.VISIBLE
            udp.visibility = route.visibility
            if (config != null) {
                route.text = getString(R.string.network_route, getString(if (config.route == "direct") R.string.network_direct else R.string.network_proxy))
                udp.setText(when (config.route) { "http" -> R.string.network_udp_http; "socks5" -> R.string.network_udp_socks; else -> R.string.network_udp_direct })
            }
            handler.postDelayed(this, 1000)
        }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(24), dp(24), dp(24), dp(24)) }
        root.setOnApplyWindowInsetsListener { view, insets ->
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars())
                view.setPadding(dp(24) + bars.left, dp(24) + bars.top, dp(24) + bars.right, dp(24) + bars.bottom)
            }
            insets
        }
        fun text(value: String, appearance: Int, gap: Int = 16): TextView = MaterialTextView(this).apply {
            text = value; setTextAppearance(appearance)
            root.addView(this, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(gap) })
        }
        text(getString(R.string.app_name), com.google.android.material.R.style.TextAppearance_Material3_TitleMedium, 28)
        text(getString(R.string.network_title), com.google.android.material.R.style.TextAppearance_Material3_HeadlineSmall, 12)
        text(getString(R.string.network_intro), com.google.android.material.R.style.TextAppearance_Material3_BodyLarge, 28)
        status = text(getString(NetworkState.message), com.google.android.material.R.style.TextAppearance_Material3_TitleMedium, 20)
        setup = text(getString(R.string.network_setup), com.google.android.material.R.style.TextAppearance_Material3_BodyMedium, 20)
        route = text("", com.google.android.material.R.style.TextAppearance_Material3_BodyMedium, 12)
        udp = text("", com.google.android.material.R.style.TextAppearance_Material3_BodyMedium, 20)
        action = MaterialButton(this).apply {
            isAllCaps = false
            setOnClickListener {
                if (NetworkState.running) stopService(Intent(this@MainActivity, NetworkSharingService::class.java))
                else {
                    val permission = VpnService.prepare(this@MainActivity)
                    if (permission != null) startActivityForResult(permission, 1) else connect()
                }
            }
        }
        root.addView(action, LinearLayout.LayoutParams(-1, dp(52)).apply { bottomMargin = dp(24) })
        text(getString(R.string.network_privacy), com.google.android.material.R.style.TextAppearance_Material3_BodySmall)
        setContentView(ScrollView(this).apply { addView(root, ViewGroup.LayoutParams(-1, -2)) })
    }
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    override fun onResume() { super.onResume(); refresh.run() }
    override fun onPause() { handler.removeCallbacks(refresh); super.onPause() }
    @Deprecated("Platform activity result callback")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 1 && resultCode == RESULT_OK) connect()
        else NetworkState.message = R.string.network_permission
    }
    private fun connect() {
        val config = TunnelConfig.load(this) ?: return
        startForegroundService(config.putInto(Intent(this, NetworkSharingService::class.java)))
    }
}
