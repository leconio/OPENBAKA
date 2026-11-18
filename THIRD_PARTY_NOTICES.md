# Third-party notices

OPENBAKA source code is licensed under Apache-2.0. Dependencies retain their own licenses, distributed with the packaged components.

Local long-term memory search uses [Engram 3.7.0](https://github.com/Gentleman-Programming/engram/releases/tag/v3.7.0), copyright 2026 Alan Buscaglia, under MIT. Its license is copied from `config/engram.LICENSE` into `runtime/engram/LICENSE` at packaging time, and licenses of the Go runtime and 47 embedded dependency modules come from `config/engram.THIRD_PARTY_LICENSES.txt`. The pinned standalone binary contains SQLite/FTS5; no embedding model, Python environment or Docker runtime is distributed for memory.

P2P UDP and TCP mapping run inside the native Go P2P Host. The TCP HTTP-anchor / same-port STUN strategy is adapted from [NATMap 20260214](https://github.com/heiher/natmap/tree/20260214) (MIT); attribution and the complete license are included in `packages/p2p-host/NOTICE.NATMap` and the packaged `runtime/p2p/THIRD_PARTY_LICENSES.txt`. No separate NATMap executable or MSYS2 runtime is shipped.

Phone network sharing embeds [gVisor](https://gvisor.dev/) `cd110d9dec04` under Apache-2.0; its complete license is in `packages/network-host/LICENSE.gvisor` and staged in `runtime/network/`. Go standard packages and golang.org/x packages retain BSD-3-Clause licenses; github.com/google/btree is Apache-2.0. The native build collects these licenses into `runtime/network/THIRD_PARTY_LICENSES.txt`. The Android application includes Apache-2.0 Kotlin, AndroidX and Material Components for Android. The Gradle wrapper is Apache-2.0 and is a source build tool, not an application runtime. Gnirehtet was a design reference for the USB/VPN connection; its APK, relay and source are not bundled.

| Component                          | Version    | License    |
| ---------------------------------- | ---------- | ---------- |
| @deepseek-ai/dsh                   | 0.2.1-rc.5 | MIT        |
| @deepseek-ai/dsh-sdk-client        | 0.2.1-rc.5 | MIT        |
| @mobilenext/mobile-mcp             | 1.0.16     | Apache-2.0 |
| @modelcontextprotocol/sdk          | 1.32.2     | MIT        |
| @xmanrui/dsh-im                    | 5.10.0     | MIT        |
| @larksuiteoapi/node-sdk            | 1.73.0     | MIT        |
| @tencent-connect/qqbot-nodejs      | 1.0.4      | MIT        |
| pdfjs-dist                         | 6.5.438    | Apache-2.0 |
| socks-proxy-agent                  | 10.1.0     | MIT        |
| undici                             | 8.12.2     | MIT        |
| yauzl                              | 3.4.0      | MIT        |
| fast-xml-parser                    | 5.12.0     | MIT        |
| qrcode                             | 1.5.4      | MIT        |
| Tesseract.js and WASM core         | 7.0.0      | Apache-2.0 |
| Tesseract English and Chinese data | 1.0.0      | Apache-2.0 |
| paddleocr (JavaScript)             | 1.2.1      | MIT        |
| ONNX Runtime                       | 1.24.3     | MIT        |
| yaml                               | 2.8.3      | ISC        |
| yazl                               | 3.3.1      | MIT        |
| zod                                | 4.6.7      | MIT        |

Electron ships its MIT and Chromium notices, including the license for its embedded Node.js. ADB and scrcpy retain their licenses in runtime/. Mobile MCP's MobileCLI retains its FSL-1.1-ALv2 license. Sharp's native libvips components retain their LGPL-3.0-or-later notices. Preserve all library and DLL notices when packaging.

The desktop installer includes the official QQ SDK for AppID and AppSecret connections. QQ QR pairing and WhatsApp are available when running from source and fetch their dependencies from npm. Installer builds exclude the QQ QR connector, Baileys and its GPL-3.0 libsignal dependency.

Research references: [AutoGLM-GUI](https://github.com/suyiiyii/AutoGLM-GUI/tree/a0c874d824e4ece0b28370e8806c13866fef00d5) and [Mika](https://github.com/wangzan101/Mika/tree/6661b9e99a9a8f372c93845f5f9572de0711f239), both Apache-2.0. Their code and Android runtimes are not included in OPENBAKA; the references are listed for attribution of design ideas.
