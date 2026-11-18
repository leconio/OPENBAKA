# OPENBAKA Android

This is the maintained Android application, not a generated helper APK. Open this directory in Android Studio. It uses Gradle 9.3.1, AGP 9.1.0 (built-in Kotlin), JDK 17+, and Android SDK 36. Android 8+ is supported.

`./gradlew :app:assembleDebug :app:testDebugUnitTest :app:lintDebug` builds and checks the app. `:network-probe:assembleDebug` builds the separate real-device acceptance application, so instrumentation never stops the production VPN. On Windows use `gradlew.bat`, or run `npm run build:android` at the repository root to build through the WSL devflow snapshot. Set the SDK through Android Studio, `ANDROID_HOME`, or an ignored `local.properties`. Debug signing uses the standard local development keystore. Release signing and publication are separate operations.

## Layout

- `app/.../MainActivity.kt`: the application shell.
- `core/network`: validated tunnel configuration and the versioned packet framing boundary.
- `feature/network`: VPN lifecycle, USB connection, state, and shell-only desktop entry point.
- `res/values*`: English/Chinese and light/dark resources.
- `src/test`: stream framing tests. `network-probe`: network checks on an actual device, excluded from the shipped application.

Add future capabilities under `feature/<name>` and shared infrastructure under `core/<name>`. Move those packages into library modules when a real reuse or build boundary emerges. Do not put unrelated capabilities into the VPN service.

## Connection contract

The desktop creates a per-phone `adb reverse localabstract:kakabaka.network.<id> tcp:<port>`. A shell-only activity receives the socket name, a fresh 256-bit token, and the route label. The public launcher does not accept desktop configuration. The token is kept in private app storage, excluded from backup and UI, and authenticated before any packet processing. No internet listener, root access, TLS interception, or device proxy setting is needed.

Protocol v1: ASCII `KNET` + 64 hexadecimal token bytes; server replies `OKAY`; Android establishes its VPN and replies `RDY!`; then each direction sends big-endian 32-bit packet length and a raw IPv4/IPv6 packet (20–65535 bytes). A new authenticated connection supersedes a stale connection using the same session token. Tokens rotate when a desktop session is recreated. Desktop Connected status is emitted only after the VPN-ready acknowledgement, and connection IDs prevent a delayed disconnect from overwriting a newer connection.

The VPN is user initiated. First use requires Android's VPN dialog. Disconnect closes the VPN and retries the local socket with bounded backoff; this is **not** Android always-on/lockdown and does not promise to prevent phone-native connectivity after a disconnect or process death. Starting this VPN replaces another VPN in the same profile. Wi-Fi and a SIM are not required when USB is connected.
