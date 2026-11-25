# OPENBAKA

[English](README.en.md) · [Apache-2.0](LICENSE) · Windows 11 x64 / macOS 15+ Apple 芯片 · Android 8+

用一句自然语言让 AI 操作你自己的 Android 手机；不插 SIM 卡、不连 Wi-Fi 也能让手机借用电脑的网络上网；出门在外时，可以从微信、Telegram 等聊天里下任务，或者打开一条临时 H5 链接直接看手机画面、接管操作。

OPENBAKA 是一个**本地优先**的桌面手机助手。模型、凭据、聊天记录、长期记忆、文件工作区都留在你的电脑上；除了你自己部署的远程访问信令服务，没有 OPENBAKA 的公共后台。

> OPENBAKA 使用独立的桌面数据目录和应用 ID `io.github.leconio.openbaka`，Android 伴侣 ID 为 `io.github.leconio.openbaka.android`。开发接口沿用 `@kakabaka/*` 内部包名和 `KAKA_*` 环境变量。

![OPENBAKA 工作台](site/assets/app-zh.webp)

![远程查看与手机网络共享](site/assets/sharing-zh.webp)

> 这两张图是使用隔离的示例数据拍摄的界面截图，不是真实账号或真机任务记录。

## 目录

- [为什么做这个](#为什么做这个)
- [它和云手机有什么不同](#它和云手机有什么不同)
- [优势](#优势)
- [工作原理](#工作原理)
- [功能详解](#功能详解)
  - [三种手机操作模式](#三种手机操作模式)
  - [手机借用电脑网络上网](#手机借用电脑网络上网)
  - [临时链接、外网访问与 H5 接管](#临时链接外网访问与-h5-接管)
  - [从微信、Telegram 等渠道操控](#从微信telegram-等渠道操控)
  - [技能、记忆、文件与定时任务](#技能记忆文件与定时任务)
- [快速开始](#快速开始)
- [自建后台：远程访问信令与 STUN](#自建后台远程访问信令与-stun)
- [打包安装程序](#打包安装程序)
- [接入聊天渠道](#接入聊天渠道)
- [数据、安全与隐私](#数据安全与隐私)
- [已知限制与风险](#已知限制与风险)
- [开发与测试](#开发与测试)
- [目录结构](#目录结构)
- [常见问题](#常见问题)
- [许可证与致谢](#许可证与致谢)

## 为什么做这个

我一开始想用云手机：电脑上开一台云端 Android，跑自动化、挂应用、远程操作，都省事。实际用下来最大的问题不是性能，而是**出口 IP 脏**。云手机通常共享机房 IP，大量账号、脚本和注册行为从同一批地址出去，很多 App 一登录就触发风控、验证码，甚至直接封号。

于是换了个思路：不用云手机，用**你自己的真手机**。

- 手机是真的，设备型号、系统、传感器、App 安装状态都是真的。
- 网络可以走你自己电脑的出口，而不是共享机房 IP。
- 数据和账号留在自己的设备上，不交给云手机厂商。
- 不需要按小时租一台远端虚拟机；电脑开着就能用。

OPENBAKA 就是这个思路的实现：桌面端用 AI 模型理解任务，通过 ADB + scrcpy 操作手机；需要出门在外操作时，用一条临时 H5 链接把手机画面直连给浏览器；手机没有 SIM/Wi-Fi 时，还可以把电脑的网络借给手机。

> 这不是绕过平台风控的工具。账号能否登录、内容是否可用仍取决于平台、地区、账号状态和你的真实网络环境。请只操作自己拥有的设备和账号，并自行确认平台条款与账号风险。

## 它和云手机有什么不同

|               | 云手机                         | OPENBAKA                                     |
| ------------- | ------------------------------ | -------------------------------------------- |
| 设备          | 云端虚拟/托管 Android          | 你手边的真 Android 手机                      |
| 出口网络      | 机房共享 IP，容易触发风控      | 你自己电脑的网络、代理或系统 VPN             |
| 数据位置      | 云厂商服务器                   | 本地电脑；手机画面直连，不经过媒体中转       |
| 计费          | 按配置/时长租用                | 开源免费；模型 API 由你自行选择并付费        |
| 操作方式      | 云端客户端或网页               | 桌面 GUI、临时 H5 链接、微信/Telegram 等渠道 |
| 适合场景      | 批量养号、云端测试、多开       | 个人真机自动化、远程照看、跨网络操作手机     |
| 不适合        | 需要真实设备/真实网络的场景    | 大规模云手机农场、需要上百台并发设备的场景   |

OPENBAKA 面向的是**一台或几台自己的手机**：同一会话可以顺序操作多台手机，任务串行排队，不会并发抢占同一台设备。

## 优势

1. **真机 + 自己的网络。** 设备、系统、账号和出口都由你控制，不依赖共享云手机 IP。
2. **手机不插卡、不连 Wi-Fi 也能上网。** USB 连接电脑后，手机流量经电脑转发，电脑的路由、系统 VPN 或指定 HTTP/SOCKS5 代理都能复用。适合手机没卡、没 Wi-Fi、或者想让手机走电脑代理的场景。
3. **一条临时链接，外网也能看手机、接管手机。** 不需要给电脑做端口映射；桌面端生成 15 分钟有效的一次性链接，浏览器打开 H5 即可查看，点“接管”后可直接触控。画面和触控是 WebRTC 直连，不经过媒体中转服务器。
4. **从聊天里下任务。** 微信、QQ、飞书、钉钉、企业微信、Telegram、Discord、Slack、WhatsApp、Matrix、iMessage 都可以接。Telegram 等长轮询渠道不需要公网回调地址。
5. **AI 真的会操作手机。** 不是录屏脚本：模型读屏、找控件、点击、滑动、输入、启动 App、处理弹窗；支持无障碍控件树、本机 OCR + 图像、按 App 手动指定三种模式。
6. **会记住做过的事。** App 经验会保存已验证的操作路线，下次同类任务先核对页面再复用；长期记忆保存偏好和教训，跨会话可用。
7. **本地优先。** 凭据使用系统加密保存；聊天记录、附件、记忆、脚本都在本机；没有 OPENBAKA 账号体系。远程信令服务由你自己部署。
8. **不止操作手机。** 本地文件工作区、Node 脚本、定时任务、SKILL 技能包、多手机队列、附件与文档解析都可以用。

## 工作原理

```mermaid
flowchart LR
  U[你] -->|桌面 GUI| H[OPENBAKA 桌面 Host]
  U -->|微信 / Telegram 等| C[聊天渠道]
  C <--> H
  H <-->|自选模型 API| M[OpenAI 兼容 / Responses / Claude / Ollama]
  H -->|ADB + scrcpy| P[Android 真机]
  P -->|scrcpy 视频 / ADB 截图| H
  H -->|WebRTC 直连| B[H5 访客页面]
  B <-->|信令 / STUN| S[你自建的信令服务]
  H <--> S
  P -.->|手机网络共享: VPN + ADB reverse| H
  H -.->|电脑网络 / 代理| I[互联网]
```

- **桌面 Host**：Electron 应用，负责任务队列、模型调用、手机工具、渠道、附件、记忆和本地工作区。
- **执行链**：宿主 → DeepSeek Harness（DSH）→ Mobile MCP → ADB / scrcpy → Android。
- **手机网络共享**：Android 伴侣 App 建立 VPN，把手机 TCP/UDP 流量经 ADB reverse 送到桌面端的用户态网络栈（Go + gVisor），再按出口设置访问网络。
- **远程访问**：桌面端的原生 P2P Host 先尝试 IPv6 TCP，再尝试 NATMap IPv4 TCP 映射；信令服务只负责临时房间和连接协商，媒体与触控走 WebRTC 直连。

## 功能详解

### 三种手机操作模式

在「设置 → 通用 → 手机操作」中选择。默认使用 **OCR + 图像**。

| 模式 | 读屏方式 | 优点 | 限制与适用场景 |
| --- | --- | --- | --- |
| **OCR + 图像**（默认） | 优先读取 scrcpy 视频帧，在本机用 PaddleOCR PP-OCRv5 / Tesseract 识别文字和位置；串流不可用时读 ADB 截图，画面相同则复用结果 | 不依赖控件树；对自绘界面、游戏、Flutter/Unity 等控件信息少的 App 更通用；可单独请求截图让视觉模型判断图标 | OCR 可能识别错字、漏字；纯图标或复杂布局需要模型看截图；比无障碍慢一些 |
| **无障碍** | 通过 MobileCLI / UiAutomation 读取 Android 控件树，按文字、描述、控件 ID 和边界查找目标 | 文字和坐标精确；速度快；不需要截图；适合常规原生 App | 部分 App 屏蔽无障碍或控件信息很少；WebView、游戏、自绘界面可能拿不到有效节点 |
| **手动** | 先列出选中手机当前用户的已安装 App，按包名逐个选择模式；未配置的 App 默认用无障碍 | 可以针对每个 App 选择最合适的模式；设置会应用到连接本电脑的同名 App | 需要先配置；手动模式本身不改变读屏方式，只是按 App 覆盖默认选择 |

三种模式都支持：在确认物理屏幕关闭后，用本机加密保存的锁屏 PIN/密码自动解锁；任务中再次锁屏时重试；手动接管时保持当前 App。

### 手机借用电脑网络上网

入口：打开手机画面 →「手机网络共享」→「开启共享」。首次使用时，桌面端会把随包的 OPENBAKA Android App 安装到手机，Android 会请求 VPN 权限。

在「设置 → 网络 → 手机上网出口」选择：

- **手机自身网络**：立即停止共享，手机使用自己的 Wi-Fi/移动数据。
- **共享电脑网络**（默认）：手机的 TCP/UDP 流量经电脑出口，遵循电脑的路由和已有系统 VPN。
- **使用电脑上的指定代理**：使用同一页填写的 HTTP 或 SOCKS5 上游。
  - HTTP 只支持 CONNECT，阻断通用 UDP。
  - SOCKS5 的 UDP 需要上游支持 `UDP ASSOCIATE`；收到实际回包前显示“未验证”。
- DNS 经所选出口使用 DNS over HTTPS，默认 `https://dns.alidns.com/dns-query`，不会偷偷改走手机自己的网络。
- 转发 TCP 和 UDP，不转发 ICMP；不能用 `ping` 成败判断共享是否正常。

连接方式：

- USB：Android 8 及以上，不需要 Root、手机 Wi-Fi 或 SIM 卡。
- 无线调试：Android 11 及以上，手机和电脑需要在可互通的局域网内。完全没网、没 Wi-Fi 时只能用 USB。
- 双连接时优先 USB；拔线后尝试已配对的无线调试，重新插线切回 USB；都断开时显示重连中。

**关于“不插卡、不连 Wi-Fi 刷 TikTok”：** 网络共享确实能让手机在没有 SIM/Wi-Fi 的情况下经电脑上网，网页、视频、App 的流量都会走电脑出口。但 TikTok 能不能正常登录、看到什么地区的内容，还取决于电脑出口的地区和线路、账号注册地、设备环境以及平台自己的风控策略。OPENBAKA 不修改 SIM、地区、设备指纹，也不承诺解锁任何地区内容；请自行确认平台条款和账号风险。

### 临时链接、外网访问与 H5 接管

远程访问需要**你自己部署信令服务和 STUN**。开源版不内置公共信令服务，也不包含任何托管后台。

使用流程：

1. 在「设置 → 网络 → 网络穿透」填写自建信令地址（例如 `https://mirror.example.com/p2p`），保存后点「检查连接」。
2. 在已授权的渠道会话里让助手分享手机画面（或从桌面「手机分享」创建链接）。
3. 助手调用 `share_phone`，信令服务创建一个随机房间，返回类似 `https://mirror.example.com/p2p/s/<room>#key=<password>` 的链接。
4. 链接发回当前渠道会话；链接最长有效 15 分钟（桌面手动创建可选 5/15/30/60 分钟）。
5. 浏览器打开后默认是**只查看**，Agent 继续操作。画面开始传输后，链接绑定到观看端的公网 IP。
6. 点「接管」：桌面端先设置人工操作门、等待已下发的手机调用结束、释放输入，然后才授权远程触控。
7. 处理完在 H5 点「已完成，继续任务」，或在原会话回复 `/continue` /「继续任务」。关闭页面、刷新、断网或过期都不算完成。

安全特性：

- 链接一次性、随机、15 分钟过期；分享票据只保存在 H5 页面内存。
- 第一个视频来源 IP 绑定房间；同一公网 IP 可刷新或重开，其他 IP 不能复用邀请。
- 房间创建、加入和信令按来源 IP 及总量限速。
- 视频和触控是桌面与浏览器之间的 WebRTC 直连，信令服务不中转媒体。
- 被控电脑通常不需要手动端口映射，但对称 NAT、企业防火墙、部分 VPN 仍可能导致直连失败；本项目没有 TURN 中转。

### 从微信、Telegram 等渠道操控

渠道使用**你自己的账号或机器人**，OPENBAKA 不提供、不共享开发者 AppID、App Secret 或机器人 Token。

- 微信 ClawBot：扫码绑定。
- Telegram：在 BotFather 创建 Bot，填 Token；长轮询，不需要公网地址。
- QQ、飞书、钉钉、企业微信智能机器人、Discord、Slack、WhatsApp、Matrix、企业微信自建应用、iMessage 等见[渠道说明](docs/channels.md)。

典型用法：

- 在聊天里直接说“帮我看一下手机现在在哪个页面”“打开设置，把亮度调低”。
- 授权过的会话可以接收图片和文件，任务结果、截图或文件可以回传。
- 执行中继续发消息会成为当前任务的补充（steer），不会重启任务；明确说“新任务：…”或 `/queue` 才进入队列。
- `/status`、`/stop`、`/new`、`/help` 只作用于当前授权会话。
- 第一次给机器人发消息后，需要在桌面点「允许这个聊天」，之后的同一发送者/群才可下任务。
- 需要人工点手机、输入密码或完成验证时，助手可以发送临时链接，让远程用户接管；没有授权或目标不明确时不会主动创建。

### 技能、记忆、文件与定时任务

- **SKILL**：把常用步骤保存为技能，新建、编辑或导入 `SKILL.md`；新任务可自动匹配或手动选择。格式见[技能库说明](docs/skills-library.md)。
- **长期记忆**：本机加密保存偏好、教训和已验证的解决办法；检索使用内置 Engram，不需要下载 embedding 模型。可用 `<private>…</private>` 标记不进记忆的原文；可说“忘记这条记忆”。详见[渠道说明](docs/channels.md)。
- **App 经验**：成功完成只读导航后，助手可以保存该 App 的已验证路线；下次先核对当前实机页面，再逐步复用。可在「设置 → 数据控制 → 会话与文件 → App 经验 → 管理」查看、搜索、启停或删除。用户可以说“这次别记”。
- **本地工作区**：文件默认在应用数据目录的 `workspace/`；助手可以保存并运行 Node 脚本、处理附件、回传结果。已保存脚本可以做成定时任务，执行时不需要模型或手机。见[本地文件与脚本](docs/local-workspace.md)。
- **定时任务**：延时、一次性、每日、工作日、每周；支持手机任务、本地脚本和手机事件触发。电脑需保持唤醒且 App 运行。
- **多手机**：同一会话可顺序操作多台手机；手机任务严格排队，一台手机同一时间只有一个执行者。预览可以切换，但执行始终使用任务绑定的手机集合。

## 快速开始

### 环境要求

- **桌面**：Windows 11 x64，或 macOS 15+ Apple 芯片。Windows 是当前主要开发与验收平台；macOS 可从源码构建。
- **Node**：`24.22.1`（见 `.nvmrc`）。
- **手机**：Android 8+，开启开发者选项和 USB 调试；无线调试需要 Android 11+。
- **模型**：你自己的 OpenAI 兼容 Chat Completions、OpenAI Responses、Claude Messages 或本机 Ollama 服务。
- **远程访问后台**：可选，但临时链接功能需要你自己部署（见下文）。

### 从源码运行

首次使用可按[源码运行、打包和验收指南](docs/build-and-run.md)逐项安装工具并检查手机连接、模型和运行产物。

```sh
git clone https://github.com/leconio/OPENBAKA.git
cd OPENBAKA
npm ci
npm start
```

首次启动后：

1. 打开 **设置 → 主模型**，填写服务地址、协议、模型 ID 和 API Key，点「检查连接」。
2. 打开 **我的设备 → 连接手机**。USB 连接时在手机上允许调试授权；无线调试可扫码或手动输入 IP、端口和配对码。
3. 打开 **查看手机** 确认画面正常，再在任务输入框里试一句“查看系统版本”。
4. 如果要使用手机网络共享，首次开启时按提示在手机上确认 VPN 权限。

开发环境需要 ADB 和 scrcpy。可以：

- 安装 Android platform-tools 和 scrcpy，然后在 **设置 → 诊断 → 组件** 里填写 ADB / scrcpy 可执行文件路径；或
- 运行 `npm run runtime:download` 下载固定版本的工具，然后在设置中选择 `.cache/runtime/<platform>-<arch>/` 下的 ADB 和 scrcpy。要装配完整的桌面运行目录，按[打包步骤](#打包安装程序)准备 Go 组件和伴侣 APK。

打包安装程序时会随包附带 ADB、scrcpy、P2P Host、Android 伴侣 App 和固定依赖，最终用户不需要另外安装这些工具。

### 模型协议

| 协议 | 典型地址 | 说明 |
| --- | --- | --- |
| OpenAI 兼容 Chat Completions | `https://api.example.com/v1` | 大多数兼容服务、Ollama |
| OpenAI Responses | 服务商提供的 Responses 端点 | 支持 Responses API 的服务 |
| Claude Messages | `https://api.anthropic.com` | Claude Messages 协议 |
| Ollama | `http://127.0.0.1:11434/v1` | 本机模型；名称含 `cloud` 表示云路由 |

模型能力按实际配置：只有开启图片/媒体能力且模型支持时，助手才会把截图或附件交给视觉模型。详见[模型接入说明](docs/model-providers.md)。

### 手机端伴侣 App

普通手机操作只需要 ADB + scrcpy。首次启用**手机网络共享**时，桌面会安装 `openbaka-android.apk`，并请求 Android VPN 权限。

从源码构建伴侣 App：

```sh
npm run build:android
```

安装 JDK 17 或更高版本和 Android SDK 36，配置 `JAVA_HOME` 和 `ANDROID_HOME`。命令使用仓库内的 Gradle Wrapper，运行单测和 lint，并把伴侣 APK 和构建摘要放到 `.cache/runtime/<platform>-<arch>/network/`。

## 自建后台：远程访问信令与 STUN

### 需要部署什么

远程 H5 链接需要三样东西：

1. **信令 broker**：创建临时房间、校验票据、提供 H5 静态页面。
2. **STUN**：帮助访客和桌面端发现公网地址、建立 WebRTC 直连。
3. **HTTPS/WSS 入口**：浏览器要求安全上下文，信令走 WSS。

桌面端和手机**不需要公网 IP，也不需要手动端口映射**；但桌面端所在网络必须允许出站 WSS/UDP，并且 NAT 类型允许直连。媒体和触控不经过服务器。

`ops/p2p-broker/` 已经包含 Compose、Caddy、coturn 和 nftables 配置。

### 服务器准备

- 一台有公网 IPv4 的 Linux 服务器；有公网 IPv6 更好（桌面端会优先尝试 IPv6 直连）。
- 一个域名，例如 `mirror.example.com`，添加 **DNS-only** 的 A/AAAA 记录，指向服务器。
- 开放入站：TCP 80、TCP 443、TCP 3478、UDP 3478。
- 安装 Docker Engine 和 Compose v2。
- 信令域名使用 DNS-only 记录。Caddy 需要直接接收客户端连接，STUN 需能从客户端直达 TCP/UDP 3478。

### 构建部署包

在源码目录（已执行 `npm ci`）：

```sh
node scripts/p2p/build-web.mjs
node scripts/p2p/assemble-broker.mjs
```

第二条命令会校验 H5 资源的源码快照和逐文件哈希，输出类似：

```json
{ "sourceSnapshotId": "<build-id>", "target": "artifacts/p2p-broker/<build-id>" }
```

把 `target` 目录里的内容上传到服务器的临时目录，例如 `~/openbaka-p2p-context/`。首次安装和升级的完整流程见 [Compose 运维手册](ops/p2p-broker/README.md)。

### 安装

```sh
sudo mkdir -p /opt/kakabaka-p2p
sudo rsync -a "$HOME/openbaka-p2p-context/" /opt/kakabaka-p2p/
cd /opt/kakabaka-p2p
sudo install -d -m 0750 -o 1000 -g 1000 state tls edge-config keys

# 首次安装时生成两份独立密钥，保留已有文件
sudo sh -eu -c '
  umask 077
  set -C
  for key in signing host; do
    if [ ! -e "keys/$key" ]; then openssl rand -hex 32 > "keys/$key"; fi
  done
  chown 1000:1000 keys/signing keys/host
  chmod 0600 keys/signing keys/host
'
```

- `keys/signing`：签发票据、生成 IP 校验摘要。
- `keys/host`：用于需要宿主密钥的认证房间和运维诊断。普通桌面链接使用限速的临时房间接口，**不需要** host key。

创建 `/opt/kakabaka-p2p/.env`：

```dotenv
KAKA_BUILD_ID=<assemble-broker.mjs 输出的 build-id>
KAKA_PUBLIC_HOST=mirror.example.com
KAKA_STUN_IPV4=203.0.113.10
KAKA_STUN_IPV6=2001:db8::10
```

- `KAKA_PUBLIC_HOST` 必须与 DNS 和 Caddy 证书一致。
- `KAKA_STUN_IPV4` / `KAKA_STUN_IPV6` 填 Linux 主机网卡上实际存在的监听地址，可用 `ip -brief address` 核对。使用云厂商公网映射时，DNS 指向公网地址，coturn 绑定本机地址。
- 服务器没有公网 IPv6 时，编辑 `compose.yaml`，删除 `--listening-ip=${KAKA_STUN_IPV6...}` 这一项和对应的 `.env` 变量，只开放 IPv4 STUN。

开防火墙（以 `ufw` 为例）：

```sh
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 3478/tcp
sudo ufw allow 3478/udp
```

可选的 STUN 入站限速（nftables）：

```sh
sudo cp kakabaka-stun-firewall.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kakabaka-stun-firewall
```

该 unit 默认加载 `/opt/kakabaka-p2p/nftables.conf`；如果部署到其他目录，请同步修改。

### 启动与验证

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
curl -fsS https://mirror.example.com/p2p/api/health
```

健康响应应包含：

```json
{
  "service": "kakabaka-p2p-broker",
  "protocolVersion": 2,
  "transport": "direct-only",
  "oneTimeLinks": true,
  "invitationPolicy": "first-video-ip",
  "temporaryRooms": true,
  "build": "<build-id>",
  "tcpStun": "mirror.example.com:3478"
}
```

桌面端保存地址后，「网络穿透」会读取 HTTPS 健康响应。再从服务器外部检查 STUN 的 TCP/UDP 3478，并从另一网络打开临时链接，确认 WSS 握手和画面实际到达。

### 配置桌面端

**方式一：界面**

打开 **设置 → 网络 → 网络穿透**，在「自建信令服务」中填写 `https://mirror.example.com/p2p`。地址必须以 `/p2p` 结尾。「STUN 地址（可选）」留空时自动使用信令主机的 3478 端口；如果 STUN 在别的地址或端口，在这里填写 `host:port`。点「保存地址」后检查连接。

**方式二：配置文件（适合无人值守）**

在数据目录的 `p2p/host-config.json` 写入（数据目录可从 **设置 → 数据控制 → 打开数据目录** 找到），或设置 `KAKA_P2P_CONFIG` 指向该文件：

```json
{
  "broker": "https://mirror.example.com/p2p",
  "tcpSTUN": "mirror.example.com:3478",
  "udpSTUN": ["mirror.example.com:3478"]
}
```

可选传输字段：

| 字段 | 说明 |
| --- | --- |
| `tcpFallbacks` | 备用 STUN/TCP 地址数组 |
| `tcpBindPort` | 本地 TCP 绑定端口，0–65535 |
| `httpKeepalive` | HTTP 保活地址，`host:port` |
| `scrcpyServerPath` | scrcpy-server 文件绝对路径 |

只有 `broker` 时使用临时房间。在同一配置里加上 `apiKey` 可启用认证房间，值应与服务器 `keys/host` 一致。通过界面修改同一信令地址的 STUN 会保留这个密钥。

### 升级与回滚

部署新的构建目录，保留 `state`、`tls`、`edge-config` 和 `keys`，更新 `.env` 中的 `KAKA_BUILD_ID`，然后执行：

```sh
docker compose up -d --build
```

正常回滚时也保留 `state`，避免房间绑定和过期状态不一致。升级后重新检查 `/p2p/api/health` 的 `build`。

### 可选：部署文档站

`site/` 是静态官网和双语用户文档，可独立部署到任意静态托管：

```sh
npm run site:build
npm run site:check
npm run site:serve   # 本地预览 http://127.0.0.1:4180/
```

部署前在 `site/site.config.json` 填写站点的 HTTPS `origin`，然后运行 `npm run release:info`。默认从 GitHub 仓库打开帮助、发布页和支持入口。详见 [site/README.md](site/README.md)。

### 可选：企业微信自建应用回调

企业微信自建应用需要公网回调地址，默认监听 `127.0.0.1:30987`。用 Caddy/Nginx 把公网 HTTPS 反代到这个本地端口，并按企业微信后台要求配置可信 IP。其他渠道（微信 ClawBot、Telegram、Discord、Slack 等）使用扫码或长轮询，不需要公网回调。

### 远程访问常见故障

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| 「未配置信令服务」 | 还没填地址 | 在「网络穿透」填写 `https://你的域名/p2p` |
| 「无法连接信令服务」 | DNS、证书、防火墙或服务未启动 | 先 `curl https://域名/p2p/api/health`，再查 Caddy/Compose 日志 |
| 「信令服务版本不兼容」 | broker 协议版本不是 2 | 用当前源码重新 `assemble-broker.mjs` 部署 |
| 检查通过但链接打不开 | 直连被 NAT/防火墙拦截 | 换网络、开 IPv6、检查 Windows 防火墙；必要时部署在有公网 IPv6 的网络 |
| 链接能看不能接管 | 只创建了查看权限 | 创建链接时打开“允许操作手机”，或在微信里要人工处理链接 |
| 链接绑定到了别的网络 | 观看端公网 IP 变了 | 重新生成链接；同一公网 IP 才能刷新重开 |
| 保存地址报“配置无效” | 地址不是 HTTPS 或不以 `/p2p` 结尾 | 使用 `https://.../p2p`，不要带查询参数或片段 |

## 打包安装程序

各平台的产物位置、打包核验和签名要求见[安装包构建指南](docs/build-and-run.md#生成桌面安装包)。

需要 Node 24.22.1、Go 1.27.3、JDK 17+ 和 Android SDK 36。先在目标 Windows 或 macOS 上准备固定版本的工具和原生组件：

```sh
npm ci
npm run runtime:download
npm run build:network
npm run build:p2p
npm run build:android
```

### Windows

运行 `npm run package:win`。产物在 `artifacts/releases/<version>/`。公开分发使用可信的 Windows 代码签名证书。

### macOS

在 Apple 芯片的 macOS 15+ 上运行 `npm run package:mac`。

正式分发需要 Developer ID Application 证书，并用 `xcrun notarytool` 公证、`xcrun stapler` 装订票据。

打包会校验伴侣 APK 与当前源码的摘要，并验证固定版本的本机依赖。桌面安装包支持通过 AppID 和 AppSecret 连接 QQ。QQ 扫码和 WhatsApp 仅在从源码运行时提供。详见 [第三方声明](THIRD_PARTY_NOTICES.md)。

### 分叉项目与商店发布

- 分叉发行时，在 `apps/desktop/src/main/app-identity.cjs`、Android Gradle 配置和桌面伴侣配置中设置自己的应用 ID。
- 在 `site/site.config.json` 配置 GitHub 仓库、发布者和下载状态，修改后运行 `npm run release:info`。可按需配置站点域名和支持邮箱。
- `config/windows-store.json` 和 `config/windows-store-listing.json`：如果你要发布 Microsoft Store 版，填写自己的 Partner Center 身份。
- 签名、公证和更新发布都使用你自己的凭据；不要把证书、Token 或私钥提交到仓库。

## 接入聊天渠道

| 渠道 | 准备 | 连接方式 |
| --- | --- | --- |
| 微信 ClawBot | 微信扫码绑定 | 腾讯 iLink 长轮询 |
| QQ | 手机 QQ 扫码创建并绑定，或自己的 AppID / AppSecret | 官方 QQ SDK WebSocket |
| 飞书 | 自己的 App ID / App Secret；发布应用并开通消息权限 | 飞书 SDK 长连接 |
| 钉钉 | 自己组织的 Client ID / Client Secret；发布 Stream 机器人 | 钉钉 Stream |
| 企业微信智能机器人 | 企微扫码创建，或自己的 Bot ID / Secret | 官方智能机器人 WebSocket |
| Telegram | 自己的 BotFather Bot Token；不要同时运行 Webhook | Bot API 长轮询 |
| Discord | 自己的 Bot Token；开启 Message Content Intent 并邀请机器人 | Gateway v10 |
| Slack | 自己工作区的 Bot Token / App Token；Socket Mode 与消息、文件权限 | Socket Mode |
| WhatsApp | 手机“关联设备”扫码 | WhatsApp Web / Baileys |
| Matrix（实验） | 自己的 Homeserver 和 Access Token | Client-Server API；只处理未加密消息 |
| 企业微信自建应用 | CorpID、AgentId、Secret、Token、EncodingAESKey；公网回调和可信 IP | 本机回调监听器，默认 `127.0.0.1:30987` |
| iMessage | 在 Mac 的信息 App 登录，授予完全磁盘访问和自动化权限 | 同一 macOS 用户会话中的 Messages.app；Windows 不可用 |

授权和隔离：

- 渠道凭据使用系统加密保存，不在界面回显。
- 第一次给机器人发消息后，需在桌面点「允许这个聊天」；之后同一平台账号、聊天/线程和发送者才能下任务。
- 断开渠道或撤销授权会停止对应的未完成任务。
- 群聊授权只覆盖该群里的该发送者。
- 平台权限、文件大小限制和地域限制仍由平台决定；发送成功不代表已读或已被处理。

完整说明与验证边界见[渠道说明](docs/channels.md)。

## 数据、安全与隐私

| 数据 | 位置/处理 |
| --- | --- |
| 模型 API Key、渠道 Token、锁屏密码 | 系统加密库保存，本机应用数据目录；不发送给模型，不写进日志 |
| 聊天记录、任务步骤、截图 | 本机数据目录；截图可作为附件或回传结果 |
| 长期记忆、App 经验 | 本机加密保存；Engram 索引只保存带密钥派生的检索词 |
| 本地文件、脚本 | 应用数据目录下的 `workspace/` |
| 远程链接 | 密码放在链接片段中；H5 只在内存保存票据；信令服务器只保存房间和观看 IP 的密钥摘要 |
| 模型请求 | 直接发往你配置的模型服务；不经过 OPENBAKA 后台 |
| 渠道消息 | 发往对应平台；平台自己的隐私政策适用 |
| 手机网络共享 | 手机流量送到你的电脑出口；不经过 OPENBAKA 服务器 |

- 没有 OPENBAKA 账号、云端同步或遥测。
- 远程信令服务由你自己部署；运维者能看到连接元数据（例如请求 IP），请像对待其他自建服务一样保护服务器。
- 停止任务只阻止后续动作，**不会撤销已经发生的点击、发送、安装、付款或删除**。
- 付款确认、短信/验证码、生物识别、未知账号密码等需要你本人完成的步骤，助手会请求人工处理。

## 已知限制与风险

- **平台与设备**：只支持 Android；不支持 iPhone。Windows 11 x64 是主要验收平台，macOS 15+ Apple 芯片可从源码构建。
- **账号风险**：自动化操作可能违反某些 App 的服务条款，可能导致账号限制或封禁。请只操作自己的设备和账号，并自行承担风险。
- **TikTok/地区内容**：网络共享只改变出口路径，不修改 SIM、地区、设备指纹或账号注册地；不能保证解锁特定地区内容或绕过风控。
- **远程直连**：没有 TURN 中转；对称 NAT、严格企业防火墙、部分 VPN 下可能连不上。电脑必须保持运行，休眠会中断链接。
- **息屏方式**：通过 scrcpy 关闭物理屏幕，不是后台虚拟屏；当前 App 仍使用手机主显示，可能与你手动操作相互影响，也不会绕过安全锁屏。
- **App 限制**：部分 App 屏蔽截图（FLAG_SECURE）、无障碍或注入事件；部分页面需要真人验证；DRM 内容可能黑屏。
- **手机网络共享**：不转发 ICMP；HTTP 代理不支持通用 UDP；SOCKS5 UDP 依赖上游；一个 Android 用户/工作资料只能有一个活动 VPN。
- **模型**：仓库不附带模型，也不提供模型额度；模型能力、价格、隐私政策和地区可用性由你选择的供应商决定。
- **渠道**：平台协议、权限和限额可能变化；Matrix 只支持未加密消息；iMessage 仅 macOS；Microsoft Store 版不含 WhatsApp。
- **多手机**：真机验收主要覆盖单台设备；多手机边界由模拟适配器测试，不等同于两台真机的完整验收。
- **许可证与品牌**：代码以 Apache-2.0 开源，但不授予 OPENBAKA 商标或品牌使用权；第三方组件和素材的许可见[第三方声明](THIRD_PARTY_NOTICES.md)。

## 开发与测试

```sh
npm ci
npm run check      # 类型、i18n、发布元数据、单元测试、构建、结构检查
npm test           # 单元测试
npm run format     # Prettier
npm start          # 构建并启动开发版本
```

界面验收使用隔离的示例数据，不需要手机或模型：

```sh
npm run verify:ui:zh
npm run verify:ui:en
npm run verify:conversation -- zh-CN
npm run verify:preview
```

真机、模型和渠道验收需要各自的明确范围和已授权设备。验收脚本中的 `SERIAL` 是占位符；设置 `KAKA_TEST_SERIAL`（部分脚本使用 `KAKA_TEST_DEVICE`）和 `KAKA_SCRCPY_EXE` 指向你自己的测试设备与 scrcpy。不要把真实设备序列号、机器路径、账号凭据或聊天内容提交到仓库。

更多命令见 [scripts/README.md](scripts/README.md)，开发约定见 [CONTRIBUTING.md](CONTRIBUTING.md)，安全报告见 [SECURITY.md](SECURITY.md)。

## 目录结构

```text
apps/
  desktop/            Electron 主进程、preload、React 渲染层
  android/            Android 伴侣 App（网络共享）与验收探针
  p2p-web/            H5 访客页面（WebRTC 直连、接管）
  p2p-broker/         信令 broker（Node）
  p2p-worker/         可选的 Cloudflare Worker 版本
packages/
  host/               宿主、任务队列、手机工具、渠道、记忆、远程访问
  network-host/       手机网络共享的 Go + gVisor 转发进程
  p2p-host/           原生 P2P Host（Go）
  i18n/               中英文文案目录
  shared/             共享模块与发布元数据
config/               打包、签名、Store 和运行依赖配置
ops/p2p-broker/       Compose、Caddy、coturn、nftables
scripts/              构建、检查、开发、打包、验收脚本
tests/                单元测试与验收脚本
docs/                 架构、渠道、手机控制、模型、工作区等文档
site/                 官网与双语用户文档（可选部署）
```

## 常见问题

**必须有一台公网服务器吗？**

只有“临时 H5 链接 / 外网远程查看”需要。桌面操作手机、本地文件、脚本、定时任务、聊天渠道都不需要 OPENBAKA 的服务器。Telegram、Discord、Slack 等长轮询渠道也不需要公网回调；企业微信自建应用需要自己的回调地址。

**手机没有 SIM 卡、也没有 Wi-Fi，能用吗？**

可以，用 USB 连接电脑，并在手机上授权 USB 调试。打开手机网络共享后，手机流量走电脑出口。完全没有任何网络时无法使用无线调试，也不能下载模型或联网应用。

**能刷 TikTok 吗？**

网络层面手机会经电脑上网；但 TikTok 的可用性取决于电脑出口地区、账号、设备和平台风控。本项目不做地区伪装，也不保证解锁特定内容。

**会被封号吗？**

自动化操作有风险，取决于 App 的条款和风控。请只使用自己的账号与设备，先在小号或低风险场景验证，不要用于批量注册、刷量、诈骗或其他违反平台规则的行为。

**iPhone 能用吗？**

不能。手机控制基于 Android 的 ADB、scrcpy 和 VPN 服务。

**支持几台手机？**

同一会话可以顺序操作多台已授权手机，任务串行排队。当前真机验收以单台设备为主，多手机边界有模拟测试；大规模并发不是本项目的目标。

**数据存在哪里？**

Windows 默认在 `%APPDATA%\OPENBAKA\host`，macOS 在应用数据目录；可在「设置 → 数据控制 → 打开数据目录」直接打开。`KAKA_DATA_DIR` 可以改位置。

**为什么没有默认信令服务？**

这是开源版的刻意选择：远程访问涉及你的设备和网络，信令服务应该由你自己控制。仓库提供完整的自建 Compose 配置和部署步骤。

## 许可证与致谢

OPENBAKA 原始代码以 [Apache License 2.0](LICENSE) 发布。第三方组件、模型和素材保留各自许可证，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

主要依赖与参考：

- [DeepSeek Harness](https://github.com/deepseek-ai) 与 [Mobile MCP](https://github.com/mobilenext/mobile-mcp)
- [scrcpy](https://github.com/Genymobile/scrcpy) 与 [Android platform-tools](https://developer.android.com/tools/releases/platform-tools)
- [gVisor](https://gvisor.dev/)、[Engram](https://github.com/Gentleman-Programming/engram)
- [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) / [RapidOCR](https://github.com/RapidAI/RapidOCR) / [Tesseract.js](https://github.com/naptha/tesseract.js)
- [NATMap](https://github.com/heiher/natmap) 的 TCP/STUN 思路
- [AutoGLM-GUI](https://github.com/suyiiyii/AutoGLM-GUI) 与 [Mika](https://github.com/wangzan101/Mika) 的研究参考

品牌名和图标不随代码许可证授权；如果你要发布衍生版本，请使用自己的名称和图标。
