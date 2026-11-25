# OPENBAKA

[简体中文](README.md) · [Apache-2.0](LICENSE) · Windows 11 x64 / macOS 15+ Apple silicon · Android 8+

Ask an AI in plain language to operate your own Android phone. The phone can use your computer's network even without a SIM card or Wi-Fi. When you are away, send tasks from WeChat, Telegram or other chat apps, or open a temporary H5 link to watch the phone and take over directly.

OPENBAKA is a **local-first** desktop phone assistant. Your model credentials, chat history, long-term memory and file workspace stay on your computer. Apart from the remote-access signaling service that you deploy yourself, there is no OPENBAKA backend.

> OPENBAKA has its own desktop data directory and app ID `io.github.leconio.openbaka`. Its Android companion uses `io.github.leconio.openbaka.android`. Internal `@kakabaka/*` package names and `KAKA_*` environment variables are supported.

![OPENBAKA workbench](site/assets/app-en.webp)

![Remote view and phone network sharing](site/assets/sharing-en.webp)

> These screenshots use isolated sample data. They are not records of a real account or a live phone task.

## Contents

- [Why this exists](#why-this-exists)
- [How it differs from a cloud phone](#how-it-differs-from-a-cloud-phone)
- [Advantages](#advantages)
- [How it works](#how-it-works)
- [Features](#features)
  - [Three phone control modes](#three-phone-control-modes)
  - [Phone internet through the computer](#phone-internet-through-the-computer)
  - [Temporary links, remote access and H5 takeover](#temporary-links-remote-access-and-h5-takeover)
  - [Control from WeChat, Telegram and other channels](#control-from-wechat-telegram-and-other-channels)
  - [Skills, memory, files and schedules](#skills-memory-files-and-schedules)
- [Quick start](#quick-start)
- [Self-host the backend: signaling and STUN](#self-host-the-backend-signaling-and-stun)
- [Package an installer](#package-an-installer)
- [Chat channels](#chat-channels)
- [Data, security and privacy](#data-security-and-privacy)
- [Known limits and risks](#known-limits-and-risks)
- [Development and testing](#development-and-testing)
- [Repository layout](#repository-layout)
- [FAQ](#faq)
- [License and acknowledgements](#license-and-acknowledgements)

## Why this exists

I first tried cloud phones: run an Android device in a data center, automate it, keep apps online, operate it remotely. The performance was fine; the problem was the **egress IP**. Cloud phones usually share data-center addresses. When many accounts, scripts and sign-ups leave from the same pool, apps trigger risk controls, ask for extra verification, or block sign-in entirely.

So I changed approach: use **your own real phone** instead.

- The device is real: model, OS, sensors and installed apps are real.
- Network traffic can leave through your own computer instead of a shared data-center IP.
- Accounts and data stay on hardware you control.
- No hourly rental of a remote virtual device; a running computer is enough.

OPENBAKA implements that idea. The desktop app understands a task with an AI model and operates the phone through ADB and scrcpy. When you are away, a temporary H5 link exposes the phone screen to a browser over a direct WebRTC connection. When the phone has no SIM or Wi-Fi, the computer can share its network with the phone.

> This is not a tool for evading platform risk controls. Whether an account can sign in, or which content is available, still depends on the platform, region, account state and your real network. Use it only on devices and accounts you own, and check the platform's terms and the risk to your account.

## How it differs from a cloud phone

| | Cloud phone | OPENBAKA |
| --- | --- | --- |
| Device | Virtual or hosted Android | Your own physical Android phone |
| Egress | Shared data-center IP, often flagged | Your computer's network, proxy or system VPN |
| Data | Vendor servers | Your computer; phone video goes peer-to-peer with no media relay |
| Cost | Per configuration and hour | Open source; you pay only for the model API you choose |
| Access | Vendor client or web page | Desktop GUI, temporary H5 link, WeChat/Telegram and other channels |
| Good for | Bulk accounts, cloud testing, many instances | Personal automation on real devices, remote supervision, operating a phone across networks |
| Not for | Workloads that need a real device or real network | Large cloud-phone farms or hundreds of concurrent devices |

OPENBAKA is built for **one or a few phones that you own**. A session can operate several phones in sequence, and phone tasks are queued, so devices never fight over the same executor.

## Advantages

1. **Real device, your network.** You control the hardware, OS, account and egress. No shared cloud-phone IP.
2. **Internet without a SIM or Wi-Fi.** Connect the phone over USB and its traffic goes through the computer, reusing the computer's routes, system VPN, or a configured HTTP/SOCKS5 proxy.
3. **A temporary link for outside access.** The desktop creates a one-time, 15-minute link. A browser opens the H5 viewer; video and touch travel directly over WebRTC, and the signaling server never relays media. No port forwarding on the controlled computer.
4. **Tasks from chat.** WeChat, QQ, Feishu, DingTalk, WeCom, Telegram, Discord, Slack, WhatsApp, Matrix and iMessage. Long-polling channels such as Telegram need no public callback URL.
5. **The AI actually operates the phone.** It reads the screen, finds controls, taps, swipes, types, launches apps and handles dialogs. Choose accessibility tree, local OCR + vision, or a per-app manual choice.
6. **It remembers verified work.** App experiences store verified routes per app and check the live page before reuse. Long-term memory keeps preferences and lessons across sessions.
7. **Local first.** Credentials use OS-backed encryption. Logs, attachments, memory and scripts stay local. There is no OPENBAKA account system. The remote signaling service is yours to deploy.
8. **More than phone control.** A persistent local workspace, Node scripts, schedules, SKILL packages, multi-phone queues, attachments and document parsing.

## How it works

```mermaid
flowchart LR
  U[You] -->|Desktop GUI| H[OPENBAKA desktop Host]
  U -->|WeChat / Telegram / ...| C[Chat channel]
  C <--> H
  H <-->|Your model API| M[OpenAI-compatible / Responses / Claude / Ollama]
  H -->|ADB + scrcpy| P[Android phone]
  P -->|scrcpy video / ADB screenshots| H
  H -->|Direct WebRTC| B[H5 viewer]
  B <-->|Signaling / STUN| S[Your self-hosted signaling service]
  H <--> S
  P -.->|Phone network sharing: VPN + ADB reverse| H
  H -.->|Computer network / proxy| I[Internet]
```

- **Desktop Host**: an Electron app that owns the task queue, model calls, phone tools, channels, attachments, memory and the local workspace.
- **Execution chain**: Host → DeepSeek Harness (DSH) → Mobile MCP → ADB / scrcpy → Android.
- **Phone network sharing**: a companion Android app starts a VPN and sends phone TCP/UDP traffic through ADB reverse to a user-space network stack on the desktop (Go + gVisor), then out through the selected route.
- **Remote access**: the native P2P host tries IPv6 TCP first, then an IPv4 TCP mapping through NATMap. The signaling service only creates rooms and exchanges connection details; media and touch use a direct WebRTC connection.

## Features

### Three phone control modes

Choose under **Settings → General → Phone control**. The default is **OCR + Vision**.

| Mode | How it reads the screen | Strengths | Limits |
| --- | --- | --- | --- |
| **OCR + Vision** (default) | Reads scrcpy video frames and runs PP-OCRv5/Tesseract locally to get text and positions. Falls back to an ADB screenshot when streaming is unavailable and reuses OCR when the frame is unchanged. Can request a screenshot for vision. | Works without a control tree; better for custom-drawn UI, games, Flutter/Unity apps with little accessibility data | OCR can misread or miss text; icon-only screens need a screenshot; slower than accessibility |
| **Accessibility** | Reads the Android control tree through MobileCLI/UiAutomation and matches text, content descriptions, IDs and bounds | Accurate text and coordinates, fast, no screenshots needed; good for native apps | Some apps block accessibility or expose very little; WebViews, games and custom UI may yield no useful nodes |
| **Manual** | Lists installed apps for the selected phone and lets you choose a mode per package. Unconfigured apps use Accessibility. | Pick the best mode for each app; settings apply to the same package on every phone connected to this computer | Needs setup; it selects a mode rather than reading the screen by itself |

All three modes support automatic unlock with a PIN/password stored encrypted on the computer after confirming the physical screen is off, retry after a mid-task lock, and keeping the current app open during manual takeover.

### Phone internet through the computer

Open the phone view → **Phone network sharing** → **Turn on sharing**. On first use the desktop installs the bundled OPENBAKA Android app on the phone; Android asks for VPN permission.

Choose the route under **Settings → Network → Phone internet connection**:

- **Phone's own network**: stop sharing immediately; the phone uses its own Wi-Fi or mobile data.
- **Share the computer's network** (default): phone TCP/UDP traffic follows the computer's routes and system VPN.
- **Use the computer's configured proxy**: an HTTP or SOCKS5 upstream configured on the same page.
  - HTTP supports CONNECT only and blocks generic UDP.
  - SOCKS5 UDP requires upstream `UDP ASSOCIATE`; it shows unverified until a reply arrives.
- DNS goes through the selected route using DNS over HTTPS (default `https://dns.alidns.com/dns-query`); it does not silently fall back to the phone's own network.
- TCP and UDP are forwarded. ICMP is not, so `ping` success is not a valid test.

Connections:

- USB: Android 8 or later. No root, phone Wi-Fi or SIM required.
- Wireless debugging: Android 11 or later, with the phone and computer on a mutually reachable LAN. Without any network at all, use USB.
- With both connections, USB wins. Unplugging falls back to a paired wireless connection; plugging back in returns to USB. If both drop, the panel shows reconnecting.

**About “no SIM, no Wi-Fi, watch TikTok”:** network sharing does put the phone online through the computer, including video apps and browsers. But whether TikTok signs in, and which region's content you see, still depends on the computer's egress region and route, the account's registration region, device environment and the platform's own risk controls. OPENBAKA does not spoof a SIM, region or device fingerprint, and does not promise access to any region's content. Check the platform's terms and the risk to your account.

### Temporary links, remote access and H5 takeover

Remote access requires **your own signaling service and STUN**. The open-source release contains no public signaling service and no hosted backend.

1. Under **Settings → Network → Network traversal**, enter your signaling address (for example `https://mirror.example.com/p2p`) and choose **Save address**. Then choose **Check connection**.
2. In an authorized channel conversation, ask the assistant to share the phone screen, or create a link from the desktop share page.
3. The assistant calls `share_phone`. The signaling service creates a random room and returns a link like `https://mirror.example.com/p2p/s/<room>#key=<password>`.
4. The link is sent back to the conversation. It lasts up to 15 minutes (the desktop share page offers 5/15/30/60 minutes).
5. The browser opens in **view-only** mode and the Agent keeps working. Once video starts, the room binds to the viewer's public IP.
6. Choose **Take control**. The desktop sets a manual gate, waits for issued phone calls to finish, releases input, and only then grants remote touch.
7. When done, choose **Done, continue task** in the H5 page, or reply `/continue` or “继续任务” in the original conversation. Closing the page, refreshing, losing the connection or letting the link expire does not count as completion.

Security properties:

- Links are random, one-time and expire; the H5 page keeps its ticket in memory only.
- The first video source IP is bound to the room. That IP may refresh or reopen the link; other IPs cannot reuse the invitation.
- Room creation, joins and signaling are rate-limited per source address and in total.
- Video and touch go directly between the desktop and the browser. The signaling service does not relay media.
- The controlled computer usually needs no manual port forwarding, but symmetric NAT, strict firewalls and some VPNs can still prevent a direct connection. There is no TURN relay.

### Control from WeChat, Telegram and other channels

Channels use **your own account or bot**. OPENBAKA does not provide or share developer AppIDs, secrets or bot tokens.

- WeChat ClawBot: scan a QR code.
- Telegram: create a bot with BotFather and paste its token. Long polling; no public address needed.
- QQ, Feishu, DingTalk, WeCom bot, Discord, Slack, WhatsApp, Matrix, WeCom self-built app and iMessage are covered in [the channel guide](docs/channels.md).

Typical behavior:

- In chat: “What screen is the phone on?”, “Open Settings and lower the brightness.”
- Authorized conversations can receive images and files; results, screenshots or files can be sent back.
- A message during execution becomes a steer for the current task, not a restart. Say “new task: …” or use `/queue` to queue a separate task.
- `/status`, `/stop`, `/new` and `/help` affect only the current authorized conversation.
- After the first message to a bot, approve the chat on the desktop with **Allow this chat**; then the same sender/group can submit tasks.
- When a task needs a person to tap the phone, enter a password or finish verification, the assistant can send a temporary link for someone to take over. It does not create one without a task, an unambiguous phone or the user's authorization.

### Skills, memory, files and schedules

- **SKILL**: save repeatable instructions, create or edit them, or import a `SKILL.md` package. Tasks can auto-match a skill or select one explicitly. See [the skills guide](docs/skills-library.md).
- **Long-term memory**: preferences, lessons and verified solutions stored encrypted on the computer. Search uses the bundled Engram runtime and needs no embedding model. Mark text with `<private>…</private>` to keep it out of memory, and say “forget this” to remove an entry. See [the channel guide](docs/channels.md).
- **App experiences**: after verified read-only navigation, the assistant can save a route for that app. Next time it checks the live page and reuses one verified step at a time. Manage them under **Settings → Data controls → Conversations and files → App experiences → Manage**; you can search, enable, disable or delete entries. Say “don't record this” to opt out.
- **Local workspace**: files live in `workspace/` under the app data folder. The assistant can save and run Node scripts, process attachments and return results. Saved scripts can run on a schedule without a model or phone. See [local files and scripts](docs/local-workspace.md).
- **Schedules**: delay, once, daily, weekdays and weekly; phone tasks, local scripts and phone-event triggers. The computer must stay awake and the app must be running.
- **Multiple phones**: a session can operate several phones in sequence. Phone tasks are strictly queued, with one executor per phone at a time. The preview can switch phones, but execution stays bound to the task's phone set.

## Quick start

### Requirements

- **Desktop**: Windows 11 x64, or macOS 15+ on Apple silicon. Windows is the primary development and acceptance platform; macOS builds from source.
- **Node**: `24.22.1` (see `.nvmrc`).
- **Phone**: Android 8 or later with developer options and USB debugging. Wireless debugging requires Android 11 or later.
- **Model**: your own OpenAI-compatible Chat Completions, OpenAI Responses, Claude Messages or local Ollama service.
- **Remote backend**: optional, but temporary links require one that you deploy (see below).

### Run from source

Follow the [source, packaging, and verification guide](docs/build-and-run.en.md) for the full tool setup, first phone connection, and expected build outputs.

```sh
git clone https://github.com/leconio/OPENBAKA.git
cd OPENBAKA
npm ci
npm start
```

On first launch:

1. Open **Settings → Main model**, enter the endpoint, protocol, model ID and API key, then choose **Check connection**.
2. Open **My devices → Connect phone**. For USB, allow debugging on the phone. For wireless debugging, scan the QR code or enter the IP, port and pairing code.
3. Open **View phone** to confirm the picture, then try “check the Android version”.
4. To use phone network sharing, allow the VPN request on the phone the first time.

Development needs ADB and scrcpy. Either:

- install Android platform-tools and scrcpy, then set the ADB and scrcpy paths under **Settings → Diagnostics → Components**; or
- run `npm run runtime:download` and select the pinned executables under `.cache/runtime/<platform>-<arch>/` in Settings. Follow the [packaging steps](#package-an-installer) to prepare a complete runtime with Go components and the companion APK.

Packaged installers include ADB, scrcpy, the P2P host, the Android companion app and pinned dependencies. End users do not install these separately.

### Model protocols

| Protocol | Typical endpoint | Notes |
| --- | --- | --- |
| OpenAI-compatible Chat Completions | `https://api.example.com/v1` | Most compatible services and Ollama |
| OpenAI Responses | The provider's Responses endpoint | For services that implement it |
| Claude Messages | `https://api.anthropic.com` | Claude Messages protocol |
| Ollama | `http://127.0.0.1:11434/v1` | Local models; a `cloud` name means a cloud route |

Model capabilities follow your configuration. Screenshots and media are sent to a vision model only when media input is enabled and the model supports it. See [model connections](docs/model-providers.md).

### Android companion app

Ordinary phone control needs only ADB and scrcpy. The desktop installs `openbaka-android.apk` the first time you enable phone network sharing. Android then asks for VPN permission.

Build the companion app from source:

```sh
npm run build:android
```

Install JDK 17 or later and Android SDK 36, then set `JAVA_HOME` and `ANDROID_HOME`. The command uses the checked-in Gradle Wrapper, runs unit tests and lint, and stages the companion APK and its build receipt in `.cache/runtime/<platform>-<arch>/network/`.

## Self-host the backend: signaling and STUN

### What you deploy

Remote H5 links need three things:

1. A **signaling broker** that creates temporary rooms, checks tickets and serves the H5 files.
2. **STUN** so the viewer and desktop can discover their public addresses and establish direct WebRTC.
3. An **HTTPS/WSS entry point**, because browsers require a secure context and signaling uses WSS.

Neither the desktop nor the phone needs a public IP or manual port forwarding. The desktop must be able to make outbound WSS and UDP connections, and its NAT must permit a direct path. Media and touch do not pass through the server.

`ops/p2p-broker/` contains the Compose, Caddy, coturn and nftables configuration.

### Server preparation

- A Linux host with a public IPv4 address; public IPv6 is better (the desktop tries IPv6 first).
- A domain such as `mirror.example.com` with **DNS-only** A/AAAA records pointing to the server.
- Inbound TCP 80, TCP 443, TCP 3478 and UDP 3478.
- Docker Engine with Compose v2.
- Use DNS-only records for the signaling hostname. Caddy needs to see the client connection directly, and STUN needs reachable TCP and UDP on port 3478.

### Build the deployment context

In the source checkout, after `npm ci`:

```sh
node scripts/p2p/build-web.mjs
node scripts/p2p/assemble-broker.mjs
```

The second command verifies the H5 source snapshot and per-file hashes, then prints something like:

```json
{ "sourceSnapshotId": "<build-id>", "target": "artifacts/p2p-broker/<build-id>" }
```

Upload the contents of `target` to a staging directory on the server such as `~/openbaka-p2p-context/`. The [Compose deployment guide](ops/p2p-broker/README.md) covers first install and upgrades.

### Install

```sh
sudo mkdir -p /opt/kakabaka-p2p
sudo rsync -a "$HOME/openbaka-p2p-context/" /opt/kakabaka-p2p/
cd /opt/kakabaka-p2p
sudo install -d -m 0750 -o 1000 -g 1000 state tls edge-config keys

# Initialize two independent keys and preserve existing files.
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

- `keys/signing`: signs tickets and viewer-IP digests.
- `keys/host`: enables authenticated rooms and operator diagnostics. Ordinary desktop links use the rate-limited temporary-room API and do **not** need the host key.

Create `/opt/kakabaka-p2p/.env`:

```dotenv
KAKA_BUILD_ID=<build-id printed by assemble-broker.mjs>
KAKA_PUBLIC_HOST=mirror.example.com
KAKA_STUN_IPV4=203.0.113.10
KAKA_STUN_IPV6=2001:db8::10
```

- `KAKA_PUBLIC_HOST` must match DNS and Caddy's certificate.
- Set `KAKA_STUN_IPV4` and `KAKA_STUN_IPV6` to addresses assigned to the Linux host. Check them with `ip -brief address`. With a cloud public-IP mapping, DNS points to the public address and coturn binds the local address.
- If the server has no public IPv6, edit `compose.yaml`, remove the `--listening-ip=${KAKA_STUN_IPV6...}` argument and the matching `.env` variable, and expose IPv4 STUN only.

Open the firewall. With `ufw`:

```sh
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 3478/tcp
sudo ufw allow 3478/udp
```

Optional nftables limits for STUN ingress:

```sh
sudo cp kakabaka-stun-firewall.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kakabaka-stun-firewall
```

The unit loads `/opt/kakabaka-p2p/nftables.conf`. Change that path if you deploy elsewhere.

### Start and verify

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
curl -fsS https://mirror.example.com/p2p/api/health
```

A healthy response contains:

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

After saving the address, **Network traversal** reads the HTTPS health response. Check STUN over TCP and UDP 3478 from outside the host. Open a temporary link from another network to confirm the WSS connection and that the picture arrives.

### Configure the desktop

**In the UI**

Open **Settings → Network → Network traversal**, enter `https://mirror.example.com/p2p` under **Self-hosted signaling**. The address must end in `/p2p`. Leave **STUN address (optional)** empty to use the signaling host on port 3478, or enter `host:port` for a separate STUN service. Choose **Save address**, then check the connection.

**With a configuration file (unattended)**

Create `<data-folder>/p2p/host-config.json` (the data folder is available from **Settings → Data controls → Open data folder**), or point `KAKA_P2P_CONFIG` at a JSON file:

```json
{
  "broker": "https://mirror.example.com/p2p",
  "tcpSTUN": "mirror.example.com:3478",
  "udpSTUN": ["mirror.example.com:3478"]
}
```

Optional transport fields:

| Field | Meaning |
| --- | --- |
| `tcpFallbacks` | Array of fallback STUN/TCP addresses |
| `tcpBindPort` | Local TCP bind port, 0–65535 |
| `httpKeepalive` | HTTP keepalive address, `host:port` |
| `scrcpyServerPath` | Absolute path to the scrcpy-server file |

A `broker` without `apiKey` uses temporary rooms. Add `apiKey` to the same configuration for authenticated rooms and use the value in the server's `keys/host`. Saving STUN changes for the same broker keeps the key.

### Upgrade and rollback

Deploy the new build directory, keep `state`, `tls`, `edge-config` and `keys`, update `KAKA_BUILD_ID` in `.env`, then run:

```sh
docker compose up -d --build
```

Keep `state` during a normal rollback so room binding and expiry stay consistent. After upgrading, check the `build` field at `/p2p/api/health`.

### Optional: publish the docs site

`site/` is a static website and bilingual documentation that can be hosted anywhere:

```sh
npm run site:build
npm run site:check
npm run site:serve   # local preview at http://127.0.0.1:4180/
```

Before hosting the site, set its HTTPS `origin` in `site/site.config.json` and run `npm run release:info`. The app uses GitHub documentation, releases and issues by default. See [site/README.md](site/README.md).

### Optional: WeCom self-built app callback

A WeCom self-built app needs a public callback. The local listener defaults to `127.0.0.1:30987`. Put it behind Caddy or Nginx with HTTPS and configure trusted IPs in the WeCom console. Other channels (WeChat ClawBot, Telegram, Discord, Slack, and so on) use QR pairing or long polling and need no public callback.

### Remote access troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| “No signaling service configured” | No address entered | Enter `https://your-domain/p2p` under Network traversal |
| “Could not reach the signaling service” | DNS, certificate, firewall or stopped service | Run `curl https://your-domain/p2p/api/health`, then check Caddy/Compose logs |
| “Signaling service version is incompatible” | Broker protocol is not version 2 | Rebuild and deploy with `assemble-broker.mjs` from this source |
| Check passes but the link will not open | Direct path blocked by NAT or firewall | Try another network or IPv6, check Windows Firewall, or host on a network with public IPv6 |
| Link works but cannot take control | The link was created view-only | Enable phone control when creating it, or request a takeover link from chat |
| Link binds to another network | The viewer's public IP changed | Create a new link; only the same public IP can refresh or reopen |
| “Invalid configuration” when saving | Not HTTPS or missing `/p2p` | Use `https://.../p2p` without query strings or fragments |

## Package an installer

See the [packaging guide](docs/build-and-run.en.md#build-desktop-packages) for output paths, package checks, and platform signing requirements.

Install Node 24.22.1, Go 1.27.3, JDK 17 or later, and Android SDK 36. Prepare the pinned tools and native components on the target Windows or macOS computer:

```sh
npm ci
npm run runtime:download
npm run build:network
npm run build:p2p
npm run build:android
```

### Windows

Run `npm run package:win`. Output goes to `artifacts/releases/<version>/`. Use a trusted Windows signing identity for public distribution.

### macOS

On Apple silicon with macOS 15 or later, run `npm run package:mac`.

Distribution needs a Developer ID Application certificate, notarization with `xcrun notarytool`, and stapling with `xcrun stapler`.

Packaging verifies the companion APK against the current Android source and checks the pinned native tools. Installed builds support QQ with AppID and AppSecret. QQ QR pairing and WhatsApp are available when running from source. See [third-party notices](THIRD_PARTY_NOTICES.md).

### Publishing a fork or a Store edition

- For a fork, set your app IDs in `apps/desktop/src/main/app-identity.cjs`, the Android Gradle files and the desktop companion configuration.
- Set the GitHub repository, publisher and download state in `site/site.config.json` and run `npm run release:info`. Set a site origin and support email if you provide them.
- `config/windows-store.json` and `config/windows-store-listing.json` if you publish a Microsoft Store edition; use your own Partner Center identity.
- Signing, notarization and update publishing use your own credentials. Never commit certificates, tokens or private keys.

## Chat channels

| Channel | What you provide | Connection |
| --- | --- | --- |
| WeChat ClawBot | Scan with WeChat | Tencent iLink long polling |
| QQ | Scan with mobile QQ, or your AppID / AppSecret | Official QQ SDK WebSocket |
| Feishu | Your App ID / App Secret; publish the app and enable message permissions | Feishu SDK long connection |
| DingTalk | Your organization's Client ID / Client Secret; publish a Stream bot | DingTalk Stream |
| WeCom bot | Scan with WeCom, or your Bot ID / Secret | Official bot WebSocket |
| Telegram | Your BotFather bot token; do not run a webhook at the same time | Bot API long polling |
| Discord | Your bot token; enable Message Content Intent and invite the bot | Gateway v10 |
| Slack | Your workspace's bot/app tokens; Socket Mode and message/file scopes | Socket Mode |
| WhatsApp | Scan from the phone's linked devices | WhatsApp Web / Baileys |
| Matrix (experimental) | Your homeserver and access token | Client-Server API; unencrypted messages only |
| WeCom self-built app | CorpID, AgentId, Secret, Token, EncodingAESKey; public callback and trusted IPs | Local callback listener, default `127.0.0.1:30987` |
| iMessage | Sign in to Messages on macOS and grant Full Disk Access and Automation | Messages.app in the same macOS user session; unavailable on Windows |

Authorization and isolation:

- Channel credentials use OS-backed encryption and are not shown again in the UI.
- After the first message to a bot, choose **Allow this chat** on the desktop. Only the same platform account, chat/thread and sender can submit tasks.
- Disconnecting a channel or revoking a conversation stops its unfinished tasks.
- A group authorization covers only that sender in that group.
- Platform permissions, file quotas and regional limits still apply. A submitted message does not mean it was delivered or read.

See [the channel guide](docs/channels.md) for details and acceptance boundaries.

## Data, security and privacy

| Data | Storage and handling |
| --- | --- |
| Model API keys, channel tokens, lock-screen PIN/password | Encrypted with the OS credential store in the local app data folder; never sent to the model or written to logs |
| Chats, task steps, screenshots | Local app data; screenshots can be attachments or returned results |
| Long-term memory, app experiences | Encrypted locally; the Engram index stores only keyed search terms |
| Local files and scripts | `workspace/` under the app data folder |
| Remote links | Password lives in the URL fragment; the H5 page keeps its ticket in memory; the signaling server stores only the room and a keyed digest of the viewing IP |
| Model requests | Sent directly to the model service you configure; no OPENBAKA backend |
| Channel messages | Sent through the platform; the platform's own privacy policy applies |
| Phone network sharing | Phone traffic goes through your computer; no OPENBAKA server |

- There is no OPENBAKA account, cloud sync or telemetry.
- You run the signaling service. Its operator can see connection metadata such as request IPs; protect the server like any other self-hosted service.
- Stopping a task prevents later actions. It does **not** undo a click, send, install, payment or deletion that already happened.
- Payment confirmation, SMS/verification codes, biometric checks and unknown account passwords require you.

## Known limits and risks

- **Platforms and devices**: Android only; no iPhone. Windows 11 x64 is the primary acceptance platform; macOS 15+ Apple silicon builds from source.
- **Account risk**: automation can violate an app's terms and lead to limits or bans. Use it only on your own devices and accounts, and accept the risk.
- **TikTok and regional content**: network sharing changes the egress path only. It does not change the SIM, region, device fingerprint or account registration region, and cannot guarantee access to a region's content or bypass risk controls.
- **Remote direct connection**: there is no TURN relay. Symmetric NAT, strict corporate firewalls and some VPNs can prevent a connection. The computer must stay running; sleep breaks the link.
- **Screen-off approach**: scrcpy turns the physical screen off; this is not a background virtual display. The current app still uses the phone's main display, so manual use can conflict, and it does not bypass a secure lock screen.
- **App limits**: some apps block screenshots (FLAG_SECURE), accessibility or injected input; some pages require human verification; DRM video may be black.
- **Phone network sharing**: no ICMP forwarding; HTTP proxy has no generic UDP; SOCKS5 UDP depends on the upstream; one Android user/work profile allows one active VPN.
- **Models**: the repository ships no model and no model quota. Capability, price, privacy policy and regional availability come from the provider you choose.
- **Channels**: platform protocols, permissions and quotas can change. Matrix supports unencrypted messages only; iMessage is macOS-only; the Microsoft Store edition excludes WhatsApp.
- **Multiple phones**: live acceptance mainly covers a single device. Multi-phone boundaries use simulated adapters and are not the same as two physical phones.
- **License and brand**: code is Apache-2.0, but no trademark or brand license is granted. Third-party components and assets retain their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Development and testing

```sh
npm ci
npm run check      # types, i18n, release metadata, unit tests, build, structure
npm test           # unit tests
npm run format     # Prettier
npm start          # build and launch the development app
```

UI acceptance uses isolated sample data and needs no phone or model:

```sh
npm run verify:ui:zh
npm run verify:ui:en
npm run verify:conversation -- zh-CN
npm run verify:preview
```

Live phone, model and channel acceptance each need an explicit scope and an authorized device. `SERIAL` in the acceptance scripts is a placeholder; set `KAKA_TEST_SERIAL` (some scripts use `KAKA_TEST_DEVICE`) and `KAKA_SCRCPY_EXE` for your own test device and scrcpy. Never commit real device serials, machine paths, account credentials or chat content.

See [scripts/README.md](scripts/README.md) for more commands, [CONTRIBUTING.md](CONTRIBUTING.md) for conventions, and [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## Repository layout

```text
apps/
  desktop/            Electron main process, preload, React renderer
  android/            Android companion app (network sharing) and acceptance probes
  p2p-web/            H5 viewer (WebRTC direct connection, takeover)
  p2p-broker/         Signaling broker (Node)
  p2p-worker/         Optional Cloudflare Worker variant
packages/
  host/               Host, task queue, phone tools, channels, memory, remote access
  network-host/       Go + gVisor forwarding process for phone network sharing
  p2p-host/           Native P2P host (Go)
  i18n/               English and Chinese catalogs
  shared/             Shared modules and release metadata
config/               Packaging, signing, Store and runtime configuration
ops/p2p-broker/       Compose, Caddy, coturn and nftables
scripts/              Build, check, development, packaging and acceptance scripts
tests/                Unit tests and acceptance scripts
docs/                 Architecture, channels, phone control, models, workspace
site/                 Website and bilingual documentation (optional deployment)
```

## FAQ

**Do I need a public server?**

Only for temporary H5 links and remote access. Desktop phone control, local files, scripts, schedules and chat channels do not need a OPENBAKA server. Long-polling channels such as Telegram, Discord and Slack need no public callback either; a WeCom self-built app needs your own callback address.

**The phone has no SIM and no Wi-Fi. Can I still use it?**

Yes, over USB with debugging authorized. Turn on phone network sharing and phone traffic goes through the computer. With no network at all, wireless debugging is unavailable and the phone cannot download apps or reach online services.

**Can I watch TikTok?**

At the network level, phone traffic exits through the computer. Whether TikTok works depends on the computer's egress region, the account, the device and platform risk controls. This project does not spoof a region and does not guarantee access to specific content.

**Will my account get banned?**

Automation carries risk and depends on the app's terms and risk controls. Use your own accounts and devices, test on a low-risk account first, and do not use it for bulk registration, engagement manipulation, fraud or other rule violations.

**Does it support iPhone?**

No. Phone control relies on Android ADB, scrcpy and an Android VPN service.

**How many phones?**

A session can operate several authorized phones in sequence, with tasks queued. Live acceptance mainly covers one device; multi-phone boundaries are simulated. Large-scale concurrency is not the goal.

**Where is my data?**

On Windows, under `%APPDATA%\OPENBAKA\host` by default; on macOS, in the app data directory. Use **Settings → Data controls → Open data folder**. Set `KAKA_DATA_DIR` to move it.

**Why is there no default signaling service?**

That is deliberate. Remote access touches your devices and network, so the signaling service should be under your control. The repository includes a complete Compose deployment and step-by-step instructions.

## License and acknowledgements

The original OPENBAKA code is released under the [Apache License 2.0](LICENSE). Third-party components, models and assets retain their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Main dependencies and references:

- [DeepSeek Harness](https://github.com/deepseek-ai) and [Mobile MCP](https://github.com/mobilenext/mobile-mcp)
- [scrcpy](https://github.com/Genymobile/scrcpy) and [Android platform-tools](https://developer.android.com/tools/releases/platform-tools)
- [gVisor](https://gvisor.dev/) and [Engram](https://github.com/Gentleman-Programming/engram)
- [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) / [RapidOCR](https://github.com/RapidAI/RapidOCR) / [Tesseract.js](https://github.com/naptha/tesseract.js)
- [NATMap](https://github.com/heiher/natmap) for the TCP/STUN approach
- [AutoGLM-GUI](https://github.com/suyiiyii/AutoGLM-GUI) and [Mika](https://github.com/wangzan101/Mika) as research references

The name and icons are not licensed with the code. Use your own name and artwork for derivative distributions.
