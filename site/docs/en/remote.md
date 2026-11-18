---
title: View a phone remotely
navTitle: Remote view
description: 15-minute phone mirror links, remote takeover, and network traversal checks.
updated: 2026-11-14
---

# View a phone remotely

Video goes directly between the visitor and your computer. There is no media relay. Some networks, VPNs, and firewalls never connect. Keep the computer and OPENBAKA running, and keep the phone on an authorized debugging connection.

## Ask from WeChat

Phone mirror links need your own signaling service. Enter its address under Settings → Network → Network traversal before use; no public signaling service is built in. Then, in your authorized WeChat conversation, ask the assistant for a phone mirror link. Name the phone. If the target is unclear, the assistant asks.

On the computer, open Settings → Network → Network traversal and enter the address of your own signaling service (ending in `/p2p`). Leave **STUN address (optional)** empty to use the signaling host on port 3478, or enter a separate `host:port`. This page also turns mirror links off and shows signaling and direct-connection status. If Windows Firewall requires permission, choose Allow through firewall there.

The link lasts up to 15 minutes. Once video starts, it is bound to the viewer’s public IP. Refreshing or reopening the link from that IP works until it expires. Devices that share that IP follow the same rule. The page keeps its ticket in memory. It opens in view mode and the assistant keeps working. Take control waits until calls already sent have finished and input is released, then remote touch is allowed. When you are done, choose Done, continue task on the page, or reply `/continue` or “继续任务” in WeChat.

One phone is shared at a time. The link goes only to that WeChat conversation. If a link expires while the task is still waiting, reply `/view` or “重发手机链接”. If sending fails, the task stays paused. Check the network traversal status or open View phone on the computer.

## Create a link on the desktop

The local page is titled Phone sharing and has to be opened from OPENBAKA. An Android phone that is not connected and authorized cannot be shared.

- Phone chooses the device.
- Duration is 5, 15, 30, or 60 minutes.
- Allow phone control lets the visitor take control. Without it, the visitor can only watch.
- Allow waking and unlocking appears only after control is allowed. The visitor can then type the lock-screen password on the share page. The password travels directly to your computer for unlocking and does not pass through a OPENBAKA server. Leave it unused to only try waking the phone.
- Create temporary link builds a link that includes the access password in the URL fragment. Send it only to someone you trust. Do not post it.
- End share disconnects pages that are already open.

Take control and Done, continue task on the visitor page work as they do for a WeChat link: taking control pauses automatic actions first, and closing the page is not completion.

## It does not open

| What you see | Check | Then |
| --- | --- | --- |
| WeChat cannot get a link | Mirror links and signaling under Settings → Network → Network traversal | Reply `/view` after checking |
| The link does not open or stays on connecting | The computer is running, and the network allows a direct path | Use View phone on the computer |
| The task stays paused after the page is closed | Continue was not chosen | Use the page button, or `/continue` in WeChat |
| The link is tied to another network or has expired | Whether your public IP changed | Reply `/view` for a new link |
