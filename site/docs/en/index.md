---
title: OPENBAKA documentation
navTitle: About OPENBAKA
description: What must be running, and which page to open for files, a phone, or a chat channel.
updated: 2026-11-13
---

# OPENBAKA documentation

OPENBAKA runs on your computer. You describe a task; it uses the model you configure. When a task needs a phone, it operates an Android device over an authorized debugging connection.

## What must be running

- Windows 11 x64, or macOS 15 or later on Apple silicon. It does not operate an iPhone.
- You supply the model URL, model ID, and key. The installer does not include model credit.
- The installer includes Node, ADB, and scrcpy. Ordinary use does not need a separate developer setup.
- While a task or schedule runs, keep the computer awake and OPENBAKA running. Closing the window defaults to Run in background, so channel messages still arrive. To stop the app, choose Quit app. See [Data, memory, and backups](/docs/data/).
- A phone task needs an Android device that has allowed USB debugging. Web and local-file tasks can run with no phone connected.

## Three ways in

- Files or a public web page: [Complete your first task](/docs/quickstart/).
- Operate a phone: [Connect an Android phone](/docs/phones/), then [Send, stop, and take over](/docs/tasks/).
- Send a task from chat: read the shared rules in [Channels](/docs/channels/). WeChat pairing and memory are in [WeChat](/docs/wechat/).

How to fill in a model: [Configure an AI model](/docs/models/).
