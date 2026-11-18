---
title: Channels
navTitle: Channels
description: The allow rule and commands shared by every chat channel, plus the credential and one hard limit for each.
updated: 2026-11-13
---

# Channels

The account or bot is yours. The app does not ship a shared AppID, OAuth client, or bot token. Secrets are encrypted on this computer and are not shown again on the configuration page.

WeChat pairing, the memory switch, and `/continue` are in [WeChat](/docs/wechat/). The phone picture is in [View a phone remotely](/docs/remote/).

## Allow a chat

After the channel connects, send one text message in the chat, then return to the desktop and choose Allow this chat. Until you allow it, attachments are not downloaded, and that first message is not replayed.

A group allow applies only to that sender in that group. Other members cannot start tasks just because the bot is in the group.

After you change the account or the credentials, choose the allowed chats again. Revoking an allow, or disconnecting the channel, stops unfinished work in that conversation.

An allowed chat can use the shared workspace and scripts. There is no second switch for local files. Allow only people you trust. File rules are in [Files and scripts](/docs/files/).

## Commands

In an allowed conversation:

- `/status` shows the current task.
- `/stop` stops the current operation and cancels queued messages in that conversation. It does not undo an external action that already happened.
- `/new` starts a conversation. It does not start one while work is still unfinished.
- `/help` lists the commands.

An ordinary message during a run steers the current task. For a separate job, start with `new task:` or `/queue`. The full rule is in [Send, stop, and take over](/docs/tasks/).

A platform saying the message was sent does not mean the other person received it. If a file does not arrive, look at the original conversation before sending it again.

## What each channel needs

| Channel | What you provide | Hard limit |
| --- | --- | --- |
| QQ | Scan with mobile QQ, or your own AppID and AppSecret | Connects as an official QQ bot |
| Feishu | Your own App ID and App Secret | Enable message permissions and a persistent connection in Feishu |
| DingTalk | Your organization’s Client ID and Client Secret | Enable Stream mode and publish the app |
| WeCom | Your intelligent bot’s Bot ID and Secret, or a scan | Use persistent-connection mode |
| Telegram | The Bot Token from BotFather | If that bot already has a webhook, the connection is refused. Remove the webhook in Telegram first |
| Discord | Your own Bot Token | Enable Message Content Intent, then invite the bot to a server or open a DM |
| Slack | Bot Token and App Token | Enable Socket Mode. The bot token starts with `xoxb-` and the app token with `xapp-` |
| WhatsApp | Scan from Linked devices | Not included in the first Microsoft Store release |
| Matrix | Your homeserver and access token | This version receives unencrypted text only. Marked experimental |
| WeCom app | CorpID, AgentId, Secret, Token, EncodingAESKey | The local callback defaults to `127.0.0.1:30987`. The port may be 1024–65535. A public callback and a trusted enterprise IP are required |
| iMessage | Messages signed in on a Mac | macOS only, with Full Disk Access and automation permission. Unavailable on Windows. Text DMs only |

Save and connect applies the new credentials. A half-filled form left behind stays as a draft for this run of the app.
