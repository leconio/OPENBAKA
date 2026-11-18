---
title: Files and scripts
navTitle: Files and scripts
description: Where the workspace is, which formats yield text, and what a Node script can actually reach.
updated: 2026-11-13
---

# Files and scripts

A file name in the message is not the file. Attach it, or tell the assistant to use a file that is already in the workspace.

## Workspace

The workspace is `workspace/` inside the data folder. On Windows that folder is usually `%APPDATA%\OPENBAKA\host`. On macOS it is `OPENBAKA/host` under Application Support. Settings → Data controls → Open folder opens it. Files remain after you quit, restart, or run a schedule.

Every task shares this one directory. A later task can read a file left under the same name. Use a different name or subdirectory for unrelated work.

A text preview reads at most 512 KiB at a time. Handle anything larger with a script. PDF, DOCX, and XLSX can be read onward by offset until every page and spreadsheet row has been covered. A scanned PDF with no text layer is not OCR’d.

The app no longer has a fixed 32 MiB attachment quota. What fits in one read is limited by this computer’s Node buffer. A chat channel can impose a smaller limit of its own.

## Formats

Common attachments: TXT, Markdown, CSV, JSON, XML, logs, PDF, DOCX, XLSX, PNG, JPEG, WebP, GIF, MP3, OGG, WAV, M4A, MP4, and WebM.

Images keep their original resolution and encoding. Audio and video stay as the original file. The model can read them only when raw audio or video input is enabled on the main model. See [Configure an AI model](/docs/models/). If it is not enabled, the assistant says it cannot read the file. That is the expected result.

Prefer the phone app’s own save or share action for an original on the device. Known files in Download, Pictures, Movies, Music, and DCIM can be imported. App-private directories cannot.

## Scripts

The built-in Node runs `.mjs`, `.cjs`, and `.js` in the workspace. Saving a script does not run it.

- The workspace is the script’s current directory. `KAKA_WORKSPACE` points at it.
- Arguments are passed to the process directly, not through a shell.
- A script may read files the task needs, use the network, start child processes, and run programs already installed on the computer.
- It does not inherit model keys, channel credentials, `NODE_OPTIONS`, `NODE_PATH`, or host IPC.
- `npm install` from the script is not available. Put dependencies in the workspace beforehand, or call a program that is already installed.
- There is no default timeout. State one in the task when you need a limit. Stop ends that process tree.
- Symbolic links and directory junctions in the workspace are rejected.

This keeps a task from reading stored secrets. It is not a sandbox against hostile code. An allowed channel chat uses the same workspace. There is no second switch that blocks local files. Allow only senders you trust. See [Channels](/docs/channels/).

A schedule pins the entry file’s SHA-256. After you change the script, update the schedule. See [Scheduled tasks](/docs/schedules/).

## The file is wrong

| What you see | Check | Then |
| --- | --- | --- |
| The assistant cannot see the file | Only the name was sent | Attach the file, or write it into the workspace first |
| A scanned PDF comes back empty | There is no text layer | Provide a PDF with a text layer, or OCR it first |
| Audio or video cannot be read | Raw media input is off on the main model | Change the API as described on the model page, or return the original file only |
| The result is the previous task’s file | Both tasks used the same name | Use another subdirectory or file name |
