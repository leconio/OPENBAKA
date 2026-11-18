package com.kakabaka.android.feature.network

import com.kakabaka.android.R

/** Process-local observable state; session tokens never become UI or diagnostics. */
object NetworkState {
    @Volatile var message: Int = R.string.network_idle
    @Volatile var running = false
    @Volatile var route = "direct"
}
