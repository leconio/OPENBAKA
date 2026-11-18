---
title: Connect an Android phone
navTitle: Connect a phone
description: USB authorization, wireless pairing, names, paused access, the lock-screen secret, and how several phones are chosen.
updated: 2026-11-13
---

# Connect an Android phone

Use a data cable the first time. If wireless pairing fails, go back to USB. A charge-only cable never appears in the list.

## USB

1. Open My devices and choose Connect phone.
2. Connect an Android phone you are allowed to operate, using a cable that carries data.
3. Turn on Developer options and USB debugging. The menu location depends on the brand.
4. When the phone asks to allow debugging, confirm the computer, then allow it. Allow only computers you trust.
5. Return to My devices and confirm the phone is connected.

If the prompt never appears, unlock the phone, check the USB mode, or revoke the old USB debugging authorization on the phone and plug it in again. Windows uses the ADB binary shipped with the app.

## Wireless debugging

The phone and computer must be on a Wi-Fi network where they can reach each other. Enter the pairing code from the phone’s Wireless debugging screen, or scan the code the app shows. The pairing port and the connection port are different numbers. If the phone’s IP changes, connect again. Support depends on the Android version and the manufacturer.

## Name, pause, and lock screen

- Rename the phone in My devices. The interface and later prompts use that name.
- Pause assistant access keeps that phone out of task matching. You can still open a preview.
- Set a lock-screen password stores the PIN or password encrypted on this computer. It is used when a task starts, when the phone locks again during a task, and when you hand control back. The saved secret is disabled only after it was actually entered and the phone stayed locked. Do not put the password in a task message.

## Several phones

With one available phone, the task uses it. With several, the model chooses the set for that task. If the target is unclear, it asks which phone, and lists names you can recognize. After that choice, the task keeps the same phones. Switching the preview does not move a running task onto another phone. One phone has one operator at a time; later tasks wait.

## The picture

View phone opens the picture and does not pause the assistant. A dark panel does not mean the link dropped: the app tries to keep the physical screen off. To tap or type yourself, follow the takeover steps in [Send, stop, and take over](/docs/tasks/).

If the phone has no network of its own and should use the computer’s route, see [Phone network sharing](/docs/network/).

## It does not connect

| What you see | Check | Then |
| --- | --- | --- |
| It charges and is missing from the list | Charge-only cable, lock screen, USB mode | Change the cable, or revoke authorization and reconnect |
| The allow prompt never appears | An old computer authorization is still stored | Revoke USB debugging authorizations on the phone and connect again |
| Wireless pairing fails | Same LAN, wrong port | Use USB first |
| Tasks skip this phone | Pause assistant access is on | Resume access, or name the phone in the request |
