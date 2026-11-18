---
title: Scheduled tasks
navTitle: Schedules
description: What a clock, a phone event, a check-in, and a local script each require, and when a missed run is dropped.
updated: 2026-11-13
---

# Scheduled tasks

The computer must be awake and OPENBAKA must be running. Run in background keeps the process after you close the window. Quit app, or powering off, does not run the task. Sleep also depends on Keep the computer awake during phone operations and on the operating system. See [Data, memory, and backups](/docs/data/).

Run the work once by hand, then ask the assistant to save the automation. The plan exists only after that save succeeds. Open Scheduled tasks and check the time, target, and text.

## Time

A task can be a delay, one date and time, every day, weekdays, or selected weekdays. Each task stores its own IANA time zone. Say the zone when it is not the computer’s.

Daily, weekday, and weekly tasks have a same-day catch-up deadline, 23:59 by default. After the trigger is missed, the task can still start before that deadline. Past the deadline it is recorded as missed.

Scheduled tasks keeps the last 30 runs and shows whether a run is waiting for a phone, a model, a channel, or the queue.

## Phone events

A task can start when a device comes online or goes offline, power connects or disconnects, charging starts or stops, the battery crosses a threshold, the screen turns on or off, the phone locks or unlocks, an app enters or leaves the foreground, Wi-Fi connects or disconnects, Bluetooth or airplane mode changes, or an app notification arrives.

After the event, the task waits until the phone is idle. The same rule fires at most once a minute. Reading events depends on the ADB connection.

## App check-in

A check-in must name the app. The record is one of: checked in, already done, unconfirmed, failed, or needs you. If the page may have changed and the final state was not verified, the record is unconfirmed. Do not treat that as success. When sign-in or a code needs you, that run stops. After you finish, choose Run now on that task and check again.

## A local script

When the target is a saved script on this computer, it runs at the scheduled time without calling a model and without a phone or a phone screenshot. The entry file’s SHA-256 is fixed. If the file bytes change, the task refuses to run until the assistant updates the script the task uses. Changing only the time, or pausing and resuming, does not adopt the new file. Other files the script reads still come from the current workspace.

Run now tries it once. Cancel ends Node and waits until the process exits. Files already written to disk remain.

A script schedule created from a channel needs that channel still connected and the original conversation still allowed.

## It did not run

| What you see | Check | Then |
| --- | --- | --- |
| Nothing happened at the time | The computer slept, or the app quit | Keep it running, and see whether the catch-up deadline has passed |
| A script task refuses to run | The entry file changed | Update the script version on the task. Do not only change the time |
| A phone task keeps waiting | The phone is disconnected or assistant access is paused | Connect the phone. A local script task does not need one |
| A check-in says unconfirmed | No success record was verified | Do not treat it as done. Run now and check again |
