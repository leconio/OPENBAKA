# Run, package, and verify from source

[简体中文](build-and-run.md) · [Project home](../README.en.md)

Run the commands from the OPENBAKA repository root. With an installer, launch the app and configure your model and phone in Settings.

## Choose the tools you need

| What you want to do                       | What to install                                                                                      |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Launch the desktop app                    | Windows 11 x64 or macOS 15+ on Apple silicon, Git, Node `24.22.1`, and its bundled npm               |
| Use an Android phone                      | Android 8+, ADB, scrcpy, and a USB data cable. Wireless debugging needs Android 11+                  |
| Share the computer's network with a phone | Go `1.27.3`, JDK 17+, and Android SDK 36 to build the relay and companion APK                        |
| Open a temporary H5 link                  | The native Go P2P host, scrcpy-server, and a self-hosted signaling service                           |
| Build a desktop installer                 | The desktop and native build tools above. Public distribution also needs a platform signing identity |

Install **Android SDK Platform 36** and **Android SDK Build-Tools** from the Android SDK Manager. Set `JAVA_HOME` to the JDK directory and `ANDROID_HOME` to the SDK directory. Check your tools with `go version` and `java -version`. The Gradle Wrapper installs the version configured in the project. GitHub CI uses JDK 21.

## Launch the desktop app and check the connection

```sh
node --version
npm --version
npm ci
npm start
```

`npm ci` installs the locked dependencies and runs the scripts needed to install Electron. `npm start` builds `dist/` and launches Electron. Rerun `npm start` after editing source. Use `npm run check:electron` for a quick runtime check.

If ADB and scrcpy are already installed, select the absolute paths to their executables in **Settings → Diagnostics → Components**. To get the versions pinned by the project:

```sh
npm run runtime:download -- --tool=platform-tools
npm run runtime:download -- --tool=scrcpy
```

Look under `.cache/runtime/win32-x64/` or `.cache/runtime/darwin-arm64/` for `platform-tools/` and `scrcpy/`. Select `adb.exe` and `scrcpy.exe` on Windows, or the executables without extensions on macOS. Remote sharing uses the `scrcpy-server` file from the same scrcpy distribution.

1. In **Settings → Main model**, choose the protocol, endpoint, exact model ID, and API key if required. Select **Check connection**. Enable image input if your model supports it and the task needs it. See [model connections](model-providers.md).
2. Connect the phone by USB, select it in **My devices → Connect phone**, and allow USB debugging on the phone. For wireless debugging, enable pairing in **Developer options → Wireless debugging** on Android and enter the pairing address and code in the desktop app.
3. Open **View phone** and confirm the selected device and picture. Try a read-only task such as “check the Android version.” For a connection check, run `adb devices -l` with the same ADB executable selected in the app.
4. Use **Settings → Data controls** to open the data folder. On Windows, the default host directory is `%APPDATA%\OPENBAKA\host`. It contains the app's local conversations, channel credentials, and workspace.

## Build phone networking and remote sharing as needed

Phone network sharing needs the native relay and Android companion.

```sh
npm run build:network
npm run build:android
```

The Gradle Wrapper builds the companion and test APKs, runs Android unit tests and lint, and writes a build receipt. Find `openbaka-android.apk`, `openbaka-network-probe.apk`, and `android-build.json` in `.cache/runtime/<platform>-<arch>/network/`. For a source launch, use the [packaging preparation below](#build-desktop-packages) to download the tools and stage the runtime before starting the app. The first time you enable sharing, the desktop installs the companion and Android asks for VPN permission. The companion's app ID is `io.github.leconio.openbaka.android`. See [phone network sharing](phone-network-sharing.md).

Temporary links need the native P2P host:

```sh
npm run build:p2p
```

Use the [Compose deployment guide](../ops/p2p-broker/README.md) to prepare the signaling server and viewer, then save `https://your-signaling-host/p2p` under **Settings → Network → Network traversal**. Check the protocol and build digest in the HTTPS health response. Create a view link and open it from another device you control. For a cross-network check, use an independent connection and confirm that the picture arrives. Taking control requires a separate grant. See [remote access](remote-access.md).

## Build desktop packages

Prepare the pinned tools and native components on the target platform:

```sh
npm ci
npm run runtime:download
npm run build:network
npm run build:p2p
npm run build:android
```

`runtime:download` verifies the ADB, scrcpy, and Engram archives and their files. The package scripts rebuild the desktop app, assemble `dist/runtime/`, and verify the P2P host and companion against their source digests. To assemble the same runtime for a source launch, run `npm run build` and then `npm run runtime:stage`.

### Windows

```powershell
npm run package:dir
npm run verify:package
npm run package:win
```

`package:dir` writes `artifacts/releases/<version>/win-unpacked/OPENBAKA.exe`. Use `verify:package` to check the source digest, dependency resolution, notices, and tool versions in that package directory. `package:win` creates the NSIS installer `OPENBAKA Setup <version>.exe`. If you set `KAKA_RELEASE_DIR`, use the same value for packaging and verification.

### macOS

```sh
npm run package:verified -- --ci
```

This builds an `OPENBAKA.app` for local verification on Apple silicon. Prepare a local signing identity before using `npm run package:mac` to build a DMG. For distribution and updates, `npm run package:verified -- --release` requires a Developer ID Application identity and the notarization keychain profile `APPLE_KEYCHAIN_PROFILE`. Verify the DMG, update ZIP, notarization, and stapled tickets from the same candidate's receipt.

### Distribution

Use a trusted signing identity for a public Windows installer. Set `KAKA_WIN_CERT_SUBJECT` to select an installed certificate, or provide `WIN_CSC_LINK` through the build environment. A Microsoft Store package uses its own Partner Center identity and store profile. Provide signing credentials through the build environment.

Installed builds support QQ through AppID and AppSecret. QQ QR pairing and WhatsApp are available when running from source. Check `LICENSE`, `NOTICE`, and the [third-party notices](../THIRD_PARTY_NOTICES.md) in the package. Use the current candidate's `release-receipt.json` to identify the signed package, verification evidence, and updater assets. Uploading to GitHub Releases is a separate publication step.

## Verify a change

| Command                                    | What it checks                                                                                     |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `npm run check`                            | Types, language catalogs, release metadata, Electron, unit tests, the desktop build, and structure |
| `npm run format:check`                     | Source and configuration formatting                                                                |
| `npm audit --audit-level=moderate`         | Security advisories for the lockfile dependencies                                                  |
| `go -C packages/network-host test ./...`   | Phone network host tests                                                                           |
| `go -C packages/p2p-host test ./...`       | Native remote sharing host tests                                                                   |
| `npm run site:build`, `npm run site:check` | Static documentation build and link checks                                                         |

After editing `site/site.config.json`, run `npm run release:info` and commit the generated metadata together with the config. With no deployed site, the app uses the configured GitHub repository for support, docs, and releases. Record UI fixture results, device runs, live model calls, and cross-network connections as separate evidence.

## Troubleshooting

| Symptom                                                   | What to check                                                                                                        |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| The Electron executable is missing                        | Check Node and npm versions and rerun `npm ci` with installation scripts enabled                                     |
| The device shows `unauthorized` or the picture is missing | Confirm USB authorization on the phone and check the cable, selected device, and ADB/scrcpy paths                    |
| The Android SDK or APK is missing                         | Check the JDK, `ANDROID_HOME`, and SDK Platform 36, then run `npm run build:android`                                 |
| The APK or P2P host digest differs                        | Rebuild it from the current source with `npm run build:android` or `npm run build:p2p`, then stage the runtime again |
| The signaling check passes but no picture appears         | Check signaling, STUN over TCP/UDP 3478, and the actual path between the two networks                                |
