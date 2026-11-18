package com.kakabaka.android.feature.network

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Stops just this feature without opening an activity or stopping other features. */
class DesktopControlReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == "com.kakabaka.android.STOP_NETWORK") {
            context.stopService(Intent(context, NetworkSharingService::class.java))
        }
    }
}
