---
title: 接入渠道
navTitle: 接入渠道
description: 所有聊天渠道共用的授权和命令，以及每个渠道要填的凭据和一条硬限制。
updated: 2026-11-13
---

# 接入渠道

凭据是你自己的账号或机器人。应用不提供共用的 AppID、OAuth 客户端或机器人 Token。密钥加密存在这台电脑上，配置页不回显。

微信的扫码、记忆开关和 `/continue` 见[微信](/zh/docs/wechat/)。远程画面见[远程查看手机](/zh/docs/remote/)。

## 允许对话

连接成功后先在聊天里发一条文字，再回桌面点「允许这个聊天」。允许之前不下载附件，第一条消息不会自动重放。

群聊授权只针对该群里的这个发送者。别的成员不能因为机器人在群里就发任务。

换账号或更新凭据后，重新选择允许的聊天。撤销授权或断开渠道，会停掉该会话里尚未完成的操作。

已允许的聊天可以使用共享工作区和脚本，没有第二道本地文件开关。只允许你信任的人。文件规则见[文件与脚本](/zh/docs/files/)。

## 命令

在已允许的会话里：

- `/status` 查看当前任务状态。
- `/stop` 停止当前操作，并取消该会话里排队的消息。停止不撤销已经发生的外部操作。
- `/new` 新开会话。当前还有未结束的操作时不会开。
- `/help` 显示命令说明。

执行中的普通消息默认补充当前任务。要另做一件事，用「新任务：」或 `/queue`。完整规则见[发任务、停止、接管](/zh/docs/tasks/)。

平台显示已发出，不等于对方已收到。回传失败时先看原会话，再决定是否重发。

## 各渠道要准备什么

| 渠道 | 你要准备的 | 硬限制 |
| --- | --- | --- |
| QQ | 手机 QQ 扫码，或自己的 AppID 和 AppSecret | 用官方 QQ 机器人连接 |
| 飞书 | 自己的 App ID 和 App Secret | 在飞书开通消息权限和长连接 |
| 钉钉 | 所在组织的 Client ID 和 Client Secret | 启用 Stream 模式并发布应用 |
| 企业微信 | 自己的智能机器人 Bot ID 和 Secret，或扫码 | 选择长连接模式 |
| Telegram | BotFather 给出的 Bot Token | 该机器人已有 Webhook 时会拒绝连接，先在 Telegram 取消 Webhook |
| Discord | 自己的 Bot Token | 打开 Message Content Intent，并邀请到服务器或发起私聊 |
| Slack | Bot Token 和 App Token | 开启 Socket Mode。Bot Token 以 `xoxb-` 开头，App Token 以 `xapp-` 开头 |
| WhatsApp | 手机「关联设备」扫码 | Microsoft Store 首版不包含此渠道 |
| Matrix | 自己的 Homeserver 和 Access Token | 这一版只接收未加密文字。标为实验 |
| 企业微信应用 | CorpID、AgentId、Secret、Token、EncodingAESKey | 本机回调默认 `127.0.0.1:30987`，端口可改为 1024–65535。需要公网回调和企业可信 IP |
| iMessage | Mac 上的「信息」已登录 | 仅 macOS，需要完全磁盘访问和自动化权限。Windows 上不可用。只处理文字私聊 |

点「保存并连接」后才会用新凭据连接。填了一半就离开设置页时，草稿留在当前这次运行里。
