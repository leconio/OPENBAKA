---
title: Skills
navTitle: Skills
description: How a saved procedure is chosen and frozen, and what the built-in install procedure does.
updated: 2026-11-13
---

# Skills

A skill is instructions for the assistant. It does not add phone, account, or file permission. Running on a clock is separate. See [Scheduled tasks](/docs/schedules/).

## Create and import

Open SKILL and choose New workflow. Enter the name, when to use it, and the steps, including what counts as done.

Import workflow selects a package that contains `SKILL.md`. Text under `references/`, `scripts/`, and `assets/` is stored as UTF-8. Import does not run those files. Hidden files, binaries, and links are not imported.

A script under `scripts/` has to be copied into the workspace before it can run. See [Files and scripts](/docs/files/). The package itself cannot `npm install`.

Open workflows folder shows the local directory. After you edit outside the app, choose Refresh. If the editor and the file on disk disagree, copy this edit, refresh, then edit again so one save does not cover the other.

## Which one this time

The book button beside the input:

- Choose automatically matches an enabled workflow from its description.
- Skip workflows this time reads no skill.
- Or pick one enabled workflow.

Use only puts the workflow into the draft. The task starts when you send the message.

The task freezes the workflow text from the moment you send it. Later edits, disabling, and deletion apply only to new tasks. A task already sent keeps the old text.

## Install an app

The built-in workflow Install, uninstall and review permissions is enabled by default. Name the app, describe what it is for, or give a local APK path.

Sources are tried in this order until one works, unless you named a source: the vendor store already on the phone, then Google Play and other installed stores, then the official site or a developer download page. A failed entry is replaced by the next one. A local APK is read and installed by the app without an extra approval prompt.

The model judges the name, icon, developer, and package together. It asks you only when several real candidates cannot be told apart. Sign-in, codes, payment, and system checks only you can complete happen on the phone. See [Send, stop, and take over](/docs/tasks/). Uninstall and reinstall can happen in the same task. The result is the package name and version read back from the phone.

## It did not apply

| What you see | Check | Then |
| --- | --- | --- |
| Use did nothing | The message was not sent | Send it. Use only prepares the draft |
| A running task ignored an edit | The task uses the text from send time | A new task picks up the new text |
| A script in the package never ran | The script is still only in the skill folder | Copy it into the workspace, then run it |
