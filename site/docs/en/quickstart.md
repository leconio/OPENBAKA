---
title: Complete your first task
navTitle: First task
description: Check a model, send a request you can verify, and separate a short status line from the result.
updated: 2026-11-13
---

# Complete your first task

Do one thing you can check by opening the original page. Leave the phone, channels, and schedules until this works.

## Check the model

1. Open Settings → Main model. A new install includes a local Ollama profile marked saved, not verified.
2. Choose Check connection, or Add model and enter your own URL. URL and protocol are in [Configure an AI model](/docs/models/).
3. The check sends one short request and may count toward usage. No response within 90 seconds fails the check. A pass means the service answered that request. It does not mean the model can see images or operate a phone.

A local Ollama URL is usually `http://127.0.0.1:11434/v1`. A model name containing `cloud` still sends the request to a cloud service.

## Send a request you can check

Open the workspace, start a conversation, and send:

> Read https://www.iana.org/help/example-domains , say what the page is for, and include the URL that was actually fetched.

Open that URL yourself and compare it with the answer.

## What counts as done

Use the final answer and the process view. A receipt only means the app accepted the message. An early short line may say the app cannot reach the network, and the task can still finish. Judge by the final answer, the steps, and any returned file. Those failures are recorded in [Web search and downloads](/docs/web/).

## Next

- Another message in the same conversation steers the current task by default. It does not start a new one. See [Send, stop, and take over](/docs/tasks/).
- To operate a phone, [connect an Android phone](/docs/phones/) first, ask for the connected phone’s model and Android version, then compare that with About phone on the device.
