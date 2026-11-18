---
title: Phone network sharing
navTitle: Network sharing
description: Use your computer’s internet connection on your phone over USB or wireless debugging.
updated: 2026-11-14
---

# Phone network sharing

Use this when the phone needs to reach the internet through the computer. USB works on Android 8 or later without Wi-Fi or a SIM. On Android 11 or later, you can also use paired wireless debugging when the phone and computer can reach each other on the local network.

## Turn it on

On the phone picture, choose Phone network sharing, then enable it. The first time installs the OPENBAKA Android component shipped with the desktop app and asks the system for VPN permission. One Android user or work profile can have only one active VPN.

If the assistant is operating that phone, turning sharing on by hand takes over first. Stopping sharing stops the network only. It does not open a page on the phone. Quitting OPENBAKA stops sharing and removes the ADB reverse mappings it created.

When both connections are available for the same phone, sharing prefers USB. Unplugging the cable switches sharing to the available wireless debugging connection. The sharing panel shows the connection in use.

## The route

Settings → Network → Phone internet connection:

- **Phone’s own network** immediately stops sharing so the phone can use Wi-Fi or mobile data.
- **Share the computer’s network** is the default. Shared traffic follows the computer’s existing routes and system VPN.
- **Use the computer’s configured proxy** uses the HTTP or SOCKS5 proxy configured on this page.

HTTP supports CONNECT only and does not forward general UDP. Sites that depend on QUIC, and some games and voice apps, will not work. SOCKS5 needs UDP support on the upstream. The path is verified only after the page shows that a UDP response was received.

DNS goes through the selected route as DNS over HTTPS. The default is `https://dns.alidns.com/dns-query`.

ICMP is not forwarded. A failed `ping` does not mean sharing is down. Open a page in the browser.

Each phone starts and stops on its own. A failure stops forwarding for that phone and reports the error. It does not keep pretending the other phones are fine.

## There is no network

| What you see | Check | Then |
| --- | --- | --- |
| The phone stays offline | USB or wireless debugging is connected and the VPN was allowed | Check local network access between the phone and computer, or plug in USB |
| Sharing is using a different exit | Check Phone internet connection | Select Use the computer’s configured proxy and save |
| Pages are unreliable and ping always fails | ping is the test | Use a browser. An HTTP route has no UDP |
| It fights a VPN already on the phone | That user already has an active VPN | Turn the other VPN off first |
