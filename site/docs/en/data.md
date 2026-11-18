---
title: Data, memory, and backups
navTitle: Data and backups
description: The data folder, long-term memory, how long screenshots and logs stay, and the settings that change a running task.
updated: 2026-11-13
---

# Data, memory, and backups

Messages, and the phone pictures and files a task needs, go to the model you selected. After a channel is enabled, replies and attachments you allow back go to that service. This page is what stays on this computer.

## Data folder

Settings → Data controls → Open folder. On Windows the folder is usually `%APPDATA%\OPENBAKA\host`. On macOS it is `OPENBAKA/host` under Application Support. The workspace is `workspace/` inside it.

Before an upgrade, stop tasks, quit the app, and copy the whole folder. It contains `state.json`, `state.json.previous`, screenshots, and attachments. API keys, header values, channel credentials, lock-screen secrets, and the remote-access management key live in the operating system’s encrypted store and stay bound to this computer. Copying the folder does not move those secrets to another computer.

Uninstalling leaves the folder. To remove it, quit the app, then delete the folder. If the history file is damaged, the app offers recovery from a local backup and keeps the damaged file.

## Long-term memory

Memory is separate from chat history. The text is encrypted in `task-memory.json` in the data folder. It does not keep passwords, tokens, one-time codes, or a raw transcript.

You can ask to see what it remembers about a subject, correct an entry, or forget an entry. The assistant confirms only after the save or the delete succeeds.

Text inside `<private>` and `</private>` is not written to memory and is not included in an automatic summary. Nested or unclosed tags are treated as private too. The tags do not delete a conversation, attachment, screenshot, or log that already exists.

Desktop conversations use one global memory. A channel keeps its own, split by account and conversation, and does not read the desktop store. To share with WeChat, turn on Share long-term memory with WeChat. See [WeChat](/docs/wechat/).

## Screenshots, logs, and the settings that change a task

| Setting | Where | What it changes |
| --- | --- | --- |
| Keep key screenshots | Settings → Data controls | Off stops saving key screenshots. Messages and steps remain |
| Keep history screenshots | Settings → Data controls | Until manually cleared, or 1, 7, 30, or 90 days. A new install defaults to 30 days. Existing data with this unset stays until you clear it. Expiry deletes screenshots only |
| Diagnostic log retention | Settings → Diagnostics | 7, 14, or 30 days. A new install defaults to 14 days |
| Follow-up behavior | Settings → General | Steer the current task, or Queue for the next turn. See [Send, stop, and take over](/docs/tasks/) |
| Send shortcut | Settings → General | Enter sends; or Enter inserts a line and the modifier sends; or the modifier plus Enter always sends |
| When closing the window | Settings → General → Running the app | Run in background is the default, and channels can still receive. Quit app exits and disconnects channels |
| Start at login | Settings → General → Running the app | Shown for packaged Windows and macOS builds. The Microsoft Store edition does not show it. When checked, the app starts after you sign in. If macOS asks for approval, allow it in System Settings |
| Keep the computer awake during phone operations | Settings → General → Running the app | On by default. Off returns sleep to the operating system |

Settings → Diagnostics can copy a diagnostic summary. An export asks separately whether to include message text and screenshots. The summary includes the runtime, the current model, how many phones are connected, component status, and the ADB and scrcpy paths. It does not include request bodies or secrets.

Attachments that belong only to archived conversations can be cleared from Data controls. Conversations still in use are left alone.

## The backup did not include it

| What you see | Check | Then |
| --- | --- | --- |
| The new computer asks for keys again | The secrets were only in the old computer’s encrypted store | Enter them again. A folder copy does not include them |
| Uninstall was expected to delete the data | Uninstall leaves the data folder | Quit, then delete that folder |
| Memory contains a sentence that should not be there | It was wrapped in `<private>` | Later text inside the tags is not stored. Ask it to forget what is already stored |
