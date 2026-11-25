# 从源码运行、打包和验收

[English](build-and-run.en.md) · [项目首页](../README.md)

命令均在 OPENBAKA 仓库根目录执行。已有安装包的用户可以直接启动应用，在应用内配置模型和连接手机。

## 选择需要的工具

| 要做的事           | 准备                                                                             |
| ------------------ | -------------------------------------------------------------------------------- |
| 启动桌面版         | Windows 11 x64 或 macOS 15+ Apple 芯片，Git、Node `24.22.1` 和同一安装自带的 npm |
| 操作 Android 手机  | Android 8+、ADB、scrcpy、可传数据的 USB 线。无线调试需要 Android 11+             |
| 让手机借用电脑网络 | Go `1.27.3`、JDK 17+、Android SDK 36，用来构建转发器和伴侣 APK                   |
| 使用 H5 临时链接   | 本机 Go P2P Host、scrcpy-server 和自建信令服务                                   |
| 构建完整安装包     | 上述桌面和原生构建工具。正式分发另需各平台的签名身份                             |

Android SDK Manager 中安装 **Android SDK Platform 36** 和 **Android SDK Build-Tools**。将 `JAVA_HOME` 指向 JDK 根目录，将 `ANDROID_HOME` 指向 SDK 根目录。命令行可用 `go version` 和 `java -version` 检查工具，Gradle Wrapper 按项目配置安装自己的 Gradle 版本。GitHub CI 使用 JDK 21。

## 运行桌面版并完成首次检查

```sh
node --version
npm --version
npm ci
npm start
```

`npm ci` 按锁文件安装依赖，包括 Electron 安装所需的脚本。`npm start` 生成 `dist/` 并启动 Electron。日常改动后重新运行 `npm start`，快速检查 Electron 运行时可用 `npm run check:electron`。

已有 ADB 和 scrcpy 时，在 **设置 → 诊断 → 组件** 填写可执行文件的绝对路径。需要项目锁定的版本时：

```sh
npm run runtime:download -- --tool=platform-tools
npm run runtime:download -- --tool=scrcpy
```

产物位于 `.cache/runtime/win32-x64/` 或 `.cache/runtime/darwin-arm64/` 的 `platform-tools/` 和 `scrcpy/`。在设置中分别选中 `adb.exe`、`scrcpy.exe` 或 macOS 上无扩展名的程序。远程分享使用同一套 scrcpy 旁的 `scrcpy-server`。

1. 在 **设置 → 主模型** 选择协议、服务地址、模型 ID 和所需的 API Key，点 **检查连接**。模型 ID 需和服务端一致。要把图片交给模型时，确认模型支持图片输入并开启对应能力。详见[模型接入](model-providers.md)。
2. 用 USB 连接手机，在 **我的设备 → 连接手机** 选择设备，并在手机上确认调试授权。使用无线调试时，到 Android 的 **开发者选项 → 无线调试** 开启配对，再在桌面录入配对地址和配对码。
3. 打开 **查看手机**，确认选中的设备和画面。可以先发一条只读指令，例如“查看系统版本”。如果需要定位连接问题，用应用里选中的那个 ADB 可执行文件运行 `adb devices -l`。
4. 在 **设置 → 数据控制** 打开数据目录，确认应用使用的是 OPENBAKA 的目录。Windows 默认宿主目录是 `%APPDATA%\OPENBAKA\host`。会话、渠道凭据和本地工作区保存在此目录下。

## 按需构建手机网络和远程分享

手机网络共享需要本机 Go 转发器和 Android 伴侣。构建命令会用 Gradle Wrapper 生成伴侣和测试 APK，运行 Android 单测及 lint，并写入构建摘要。

```sh
npm run build:network
npm run build:android
```

`openbaka-android.apk`、`openbaka-network-probe.apk` 和 `android-build.json` 会进入 `.cache/runtime/<平台>-<架构>/network/`。源码运行时按[下文的打包准备](#生成桌面安装包)完成工具下载和运行时装配，再启动桌面。首次启用共享时，桌面安装伴侣，手机弹出 Android VPN 授权。伴侣使用包名 `io.github.leconio.openbaka.android`。更多细节见[手机网络共享](phone-network-sharing.md)。

临时链接需要在桌面端运行 Go Host：

```sh
npm run build:p2p
```

信令和网页部署在独立的 Linux 主机。按[Compose 部署手册](../ops/p2p-broker/README.md)生成并上传部署目录，在 **设置 → 网络 → 网络穿透** 保存 `https://你的信令域名/p2p`。先核对 HTTPS 健康响应里的协议和构建摘要，再创建一条查看链接，从你控制的另一台设备打开。跨网验收需要换到独立网络并确认画面实际到达。手动接管有独立的授权步骤。详见[远程访问](remote-access.md)。

## 生成桌面安装包

在要打包的同平台机器上准备固定版本的工具和原生组件：

```sh
npm ci
npm run runtime:download
npm run build:network
npm run build:p2p
npm run build:android
```

`runtime:download` 将 ADB、scrcpy 和 Engram 归档与内容哈希对照后放入本机缓存。打包命令会重新生成桌面代码，把原生运行时装配到 `dist/runtime/`，并核对 P2P Host 源码摘要、伴侣 APK 的构建摘要和 SHA-256。准备好组件后也可手动运行 `npm run build` 和 `npm run runtime:stage`，为源码启动装配同一套组件。

### Windows

```powershell
npm run package:dir
npm run verify:package
npm run package:win
```

`package:dir` 输出 `artifacts/releases/<版本>/win-unpacked/OPENBAKA.exe`。用 `verify:package` 检查解包目录的源码摘要、依赖闭包、许可证和本机工具版本。要生成 NSIS 安装器时运行 `package:win`，输出 `OPENBAKA Setup <版本>.exe`。如果改了 `KAKA_RELEASE_DIR`，用同一个值运行打包和核验。

### macOS

```sh
npm run package:verified -- --ci
```

此入口在 Apple 芯片的 macOS 上生成用于本地检查的 `OPENBAKA.app`。用 `npm run package:mac` 生成 DMG 时需准备本机签名身份。正式分发与更新用 `npm run package:verified -- --release`，需 Developer ID Application 证书及已配置的公证钥匙串描述文件 `APPLE_KEYCHAIN_PROFILE`。从同一候选的回执核对 DMG、更新 ZIP、公证和装订票据。

### 分发范围

直接分发的 Windows 安装包需要可信的代码签名身份。可用 `KAKA_WIN_CERT_SUBJECT` 选择本机证书，或通过构建环境提供 `WIN_CSC_LINK`。Microsoft Store 入口需要独立的 Partner Center 身份和商店配置。开发和签名凭据由构建环境提供。

安装包内的 QQ 用 AppID 和 AppSecret 连接。QQ 扫码和 WhatsApp 在源码运行时可用。打包后可核对包内 `LICENSE`、`NOTICE` 和[依赖声明](../THIRD_PARTY_NOTICES.md)。签名包、验收产物和更新附件以当前候选的 `release-receipt.json` 为准，上传 GitHub Releases 是分开的发布操作。

## 复查改动

| 命令                                       | 输出                                                               |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `npm run check`                            | 类型、语言目录、发布元数据、Electron、单元测试、桌面构建和结构检查 |
| `npm run format:check`                     | 源码和配置格式                                                     |
| `npm audit --audit-level=moderate`         | 依赖锁文件安全审计                                                 |
| `go -C packages/network-host test ./...`   | 手机网络宿主测试                                                   |
| `go -C packages/p2p-host test ./...`       | 远程分享原生宿主测试                                               |
| `npm run site:build`、`npm run site:check` | 静态文档站生成和链接检查                                           |

修改 `site/site.config.json` 后运行 `npm run release:info`，将新的发布元数据与源配置一起提交。没有部署网站时，应用使用配置的 GitHub 仓库作为支持、文档和发布页入口。界面夹具、真机操作、真实模型调用和跨网连接分别记录结果。

## 常见故障

| 现象                                 | 检查                                                                        |
| ------------------------------------ | --------------------------------------------------------------------------- |
| Electron 找不到可执行文件            | 核对 Node、npm 和依赖安装日志，使用 `npm ci` 完成带安装脚本的安装           |
| 设备显示 `unauthorized` 或画面没出现 | 在手机上确认 USB 调试授权，核对数据线、选中设备和配置的 ADB/scrcpy 路径     |
| 找不到 Android SDK 或 APK            | 核对 JDK、`ANDROID_HOME` 和 SDK Platform 36，再运行 `npm run build:android` |
| APK 或 P2P Host 摘要不匹配           | 用当前源码重跑 `npm run build:android` 或 `npm run build:p2p`，再装配运行时 |
| 信令检查通过但没有画面               | 分别验证信令、STUN 的 TCP/UDP 3478 和两个网络间的实际直连                   |
