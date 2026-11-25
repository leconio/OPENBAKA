# 开发与验收入口

命令从仓库根目录运行。使用 `.nvmrc` 指定的 Node 和同一安装中的 npm。

工具安装、首次启动和打包的完整步骤见[构建与验收指南](../docs/build-and-run.md)。

| 命令                                                | 用途                                                         |
| --------------------------------------------------- | ------------------------------------------------------------ |
| `npm run check`                                     | 类型、双语消息、单元测试、构建、结构与导入检查               |
| `npm run format:check`                              | 源码与配置格式                                               |
| `npm run build`                                     | 生成 `dist`，不向 `apps/` 写入产物                           |
| `npm start`                                         | 构建并启动开发版本                                           |
| `npm run clean`                                     | 只删除受检查的 `dist` 输出                                   |
| `npm run runtime:download`                          | 下载并校验 ADB、scrcpy、Engram 的固定版本                    |
| `npm run build:network` / `build:p2p`               | 构建当前平台的 Go 原生组件                                   |
| `npm run build:android`                             | 构建并核验伴侣 APK 和测试 APK                                |
| `npm run runtime:stage`                             | 校验并装配固定工具、原生宿主、伴侣和 OCR 到 `dist/runtime`   |
| `npm run package:dir`                               | 生成可运行 Windows 程序                                      |
| `npm run package:win`                               | 生成 Windows NSIS 安装包                                     |
| `npm run preview`                                   | 打开当前版本的打包预览，复用既有预览数据                     |
| `npm run preview -- --restart`                      | 在无活动任务、未保存表单时安全更新预览，并核对记录和配置摘要 |
| `npm run verify:ui:zh` / `verify:ui:en`             | 隔离的 Electron 界面与手机手势夹具                           |
| `npm run verify:channels:zh` / `verify:channels:en` | 隔离渠道、凭据、授权与附件界面验收                           |
| `npm run verify:conversation -- zh-CN`              | 连续对话界面回归，可替换为 `en`                              |
| `npm run verify:preview`                            | 只读查看与人工操作边界夹具                                   |
| `npm run verify:package`                            | 自包含产物、依赖闭包、许可证和工具版本检查                   |
| `npm run verify:icons`                              | 实际 EXE/安装器内嵌图标与原图转换结果核对                    |
| `npm run verify:installer`                          | 直接提取 NSIS 内容核对，不运行安装向导；需设置 `KAKA_7ZIP`   |
| `npm run verify:release`                            | 核对双语界面、产物、图标、安装包与最终单元测试               |

`scripts/lib/layout.mjs` 统一产物位置。可通过 `KAKA_RELEASE_DIR` 和 `KAKA_RELEASE_EVIDENCE` 覆盖安装包与验收目录；界面检查支持 `KAKA_UI_EXE`、`KAKA_UI_DATA` 和 `KAKA_UI_OUT`。

`tests/acceptance/harness/providers.mjs` 使用本机合成协议服务检查真实 DSH SDK 的工具循环。`KAKA_RUNTIME_ROOT` 可以指向打包程序的 `resources/app/dist`，核验实际随包模块。真实云模型、手机与微信收发需要各自的明确任务范围，不能从夹具结果推断完成。

远控后台的构建与部署：

```sh
npm run build:p2p                         # 构建本机 Go P2P Host 和 H5
node scripts/p2p/build-web.mjs            # 生成带源码摘要的 H5 静态资源
node scripts/p2p/assemble-broker.mjs      # 输出 artifacts/p2p-broker/<源码摘要>
```

`ops/p2p-broker/` 提供 Compose、Caddy、coturn 和 nftables 配置。部署步骤见根目录 README 的「自建后台」和 `ops/p2p-broker/README.md`。本开源版本不包含任何托管的信令服务。
