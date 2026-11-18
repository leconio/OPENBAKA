---
title: Send, stop, and take over
navTitle: Send a task
description: How a follow-up differs from a queued task, what Stop does not undo, and the takeover buttons in order.
updated: 2026-11-13
---

# Send, stop, and take over

The next message while a task is running changes that task. A separate job has to be written as a new task.

## Steer or queue

Settings → General → Follow-up behavior defaults to Steer the current task. Text, images, and files sent during a run join that task in their original order. They are read at the next step. The task does not restart.

Queue for the next turn places a message sent during a run after the current task.

These forms always start another queued task, whatever that setting is:

- A message that starts with `新任务：`, `另一个任务：`, `另外一个任务：`, `排队任务：`, `下一项任务：`, or `new task:`
- A message that starts with `/queue` or `/task`
- “After this, …” (`做完这个再……`)

The same forms work in a chat channel. Channel commands are in [Channels](/docs/channels/).

## Stop

Stop ends the current operation and cancels messages in that conversation that have not been processed. Clicks, sends, installs, and payments that already happened stay done. Before you retry, look at the phone, the files, and the other app.

## Take over

1. Open View phone. This does not pause the assistant.
2. Choose Control the phone myself. The assistant stops so you can tap, type, or finish a code or payment.
3. Choose Let AI continue. The assistant reads the current screen, then takes the next step.

Finish passwords, codes, and payments on the phone. Do not put them in the task message. Takeover from a remote page is in [View a phone remotely](/docs/remote/).

## Three different signals

A receipt means the app accepted the message. A short line in front is a status sentence and can be wrong, including a claim that the network is unavailable. The final answer, the process view, and returned files are the result. Failures already seen on the web path are in [Web search and downloads](/docs/web/).

When the context window fills, the same model compacts earlier turns. Early detail may remain only as a summary. Start a new conversation for a different long job.

## After an interruption

If the runtime stops, choose Restore service. Unfinished messages are marked interrupted. Check what already ran, then continue in the same conversation, or use Edit and resend on a failed, canceled, or interrupted message. Older conversations are in Conversation history.

One phone has one operator at a time. How several phones are chosen is in [Connect an Android phone](/docs/phones/).

## The wrong thing happened

| What you see | Check | Then |
| --- | --- | --- |
| A second goal sent during a run changed the current task | Follow-up behavior is Steer the current task | Start with `new task:` or `/queue` |
| A short line was treated as success or failure | The final answer and the process view | Wait until the turn finishes |
| An outside action remains after Stop | Stop does not roll back | Deal with that action on the phone or in the other app |
| The task stays paused after the remote page is closed | Closing is not completion | Choose Done, continue task, or reply as described in [View a phone remotely](/docs/remote/) |
