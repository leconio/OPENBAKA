package com.kakabaka.android.feature.network

import android.app.Activity
import android.content.Intent
import android.net.VpnService
import android.os.Bundle
import com.kakabaka.android.MainActivity
import com.kakabaka.android.R
import com.kakabaka.android.core.network.TunnelConfig

/** Shell-only entry point, separate from the public launcher activity. */
class DesktopConnectActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (intent.getBooleanExtra("stop", false)) {
            stopService(Intent(this, NetworkSharingService::class.java))
            finish()
            return
        }
        val config = TunnelConfig.from(intent)
        if (config == null) { finish(); return }
        config.save(this)
        val permission = VpnService.prepare(this)
        if (permission != null) startActivityForResult(permission, 1) else connect()
    }
    @Deprecated("Platform activity result callback")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 1 && resultCode == RESULT_OK) connect()
        else {
            NetworkState.message = R.string.network_permission
            startActivity(Intent(this, MainActivity::class.java))
            finish()
        }
    }
    private fun connect() {
        val config = TunnelConfig.load(this) ?: return finish()
        startForegroundService(config.putInto(Intent(this, NetworkSharingService::class.java)))
        finish()
    }
}
