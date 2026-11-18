---
title: WeChat
navTitle: WeChat
description: WeChat pairing, whether that account shares desktop memory, and the continue commands that exist only here.
updated: 2026-11-13
---

# WeChat

Credentials and hard limits for other channels are in [Channels](/docs/channels/). The phone picture is in [View a phone remotely](/docs/remote/). A connected WeChat account is not a configured remote-access service.

## Connect

1. Open Channels → WeChat.
2. Choose Scan with WeChat and confirm on the phone.
3. Send one message you can check from the linked WeChat account, and confirm the desktop returns a result.

Keep the computer on and online, and keep OPENBAKA running. A phone task also needs the target phone connected. Allowing a chat, limiting a group allow to that sender, and `/status`, `/stop`, `/new`, and `/help` work as they do on other channels.

## Long-term memory

WeChat uses its own long-term memory and does not read desktop memory. To share one store, turn on Share long-term memory with WeChat on the WeChat channel page. Changing the WeChat account resets that switch. What memory keeps is in [Data, memory, and backups](/docs/data/).

## Commands that exist only here

While a phone task is waiting for you:

- `/view` or “重发手机链接” sends the temporary viewing link again.
- `/continue`, or “继续任务”, “已完成，继续任务”, or “处理好了，继续”, continues after you finish.

Closing the browser page is not continue.

## Nothing comes back

| What you see | Check | Then |
| --- | --- | --- |
| WeChat gets no reply | The app is running, WeChat is still connected, and the message came from the linked account | On the desktop, confirm that chat is allowed |
| Nothing happens after an account change | The allow list still names the old account | Choose Allow this chat again |
| Someone else in the group gets no run | The allow was only for the original sender | Allow that sender separately |
| A file shows as returned and the other person has nothing | Accepted by the platform is not delivered | Look at the original conversation, then send again |
