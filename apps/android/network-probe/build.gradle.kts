// Device acceptance runs in another package so instrumentation never kills the VPN.
plugins { alias(libs.plugins.android.application) }
android {
    namespace = "com.kakabaka.android.networkprobe"
    compileSdk = 36
    defaultConfig {
        applicationId = "io.github.leconio.openbaka.android.networkprobe"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
