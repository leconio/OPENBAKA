---
title: Configure an AI model
description: Enter the service URL and model ID the service actually accepts, and know what the connection check proves.
updated: 2026-11-13
---

# Configure an AI model

## What the service must provide

Open Settings → Models → Main model and choose Add model. You need:

- Service URL: the base address, not a page address.
- API type: the protocol the service actually speaks.
- Model ID: the exact identifier the service accepts, not the display name.
- API key: leave it blank only for a local service that does not authenticate.

The model service understands tasks. Image input is a separate capability. OPENBAKA does not infer it from the model name; enable it in the model settings and confirm with the service.

## Match the API type and URL

| API type | Base URL example | Request endpoint |
| --- | --- | --- |
| OpenAI compatible · Chat Completions | `https://api.openai.com/v1` | `/chat/completions` |
| OpenAI Responses | `https://api.openai.com/v1` | `/responses` |
| Claude · Messages | `https://api.anthropic.com` | `/v1/messages` |

A full request endpoint such as `https://api.openai.com/v1/chat/completions` is accepted and trimmed to the base. The URL cannot contain a username, password, query string, or fragment. Put credentials in the API key or custom headers. Claude accepts the service root or `/v1`; the App normalizes the path. OpenAI-compatible services usually end in `/v1`.

Keep a gateway path prefix. The API type must match the protocol behind that prefix. Redirects are not followed with your credentials, so enter the final URL. A 3xx response usually means the address is not final.

## Keys, headers, and limits

- API keys and header values are encrypted with the system credential store. Leaving the key blank while editing keeps the saved key. Use Clear saved key to remove it.
- Custom headers: up to 20, each enabled separately, unique names compared without case, 16 KB total. Do not use transport headers such as `Host` or `Content-Length`.
- A custom authentication header replaces the generated header with the same name. Only add one when the provider requires it.
- Context window is input plus output. Maximum output must be smaller than the context window. Defaults are 131,072 and 8,192.
- For a 1M model, enter the service's real limit, such as 1,000,000 or 1,048,576. Leaving the default 131,072 caps long tasks.
- On long contexts, the first response can take minutes. The default wait is about 3 minutes; a 1M configuration allows about 12. Do not resend just because no text has appeared yet.

## Image, audio, and video

Image input is a checkbox in the model settings. For audio or video, open Original audio/video input and choose the Primary model media interface: Audio · Chat Completions accepts WAV or MP3; Audio/video · Gemini native API requires the same service to expose `generateContent`. Other API types read images only. The App does not substitute OCR, transcription, extracted frames, or another model.

## Check connection

Check connection sends a short request to verify the URL, API type, model ID, and key. It does not operate a phone and does not test image, audio, or video understanding.

Changing the API type, URL, model ID, key, or headers invalidates the previous check. Run it again after a change.

Discover models reads the service's model list. If the service has no list, type the ID. A missing list does not mean the model is unavailable.

## What goes wrong

- HTTP 404: wrong API type, base URL path, or model ID. A full request endpoint is trimmed, but the remaining base path still has to be correct.
- HTTP 401 or 403: wrong key, wrong header, or a gateway that expects a different authentication header.
- HTTP 429: quota or rate limit. Wait or check the provider account.
- A redirect: the address is not final. Enter the URL after the redirect.
- The connection check fails. Check the service URL, API type, model ID, and key.
- Image input works in chat but not in OPENBAKA. Enable image input in the model settings and confirm the service supports it for that model.
- A local Ollama entry can still route to a cloud model. Check where the model actually runs before sending private content.
- The connection check times out after 90 seconds. A slow service can fail the check while a real task still works; try a small task.
- The connection check passes, then a real task fails. The check does not cover phone, files, or media. Test one small real task.

## Charges and the decision model

Your provider bills its own requests. Connection checks, tasks, and some auxiliary replies use the service. Check its pricing and data policy.

The optional decision model helps choose phone interface targets. It is off by default. It makes extra requests and does not replace the main model or guarantee speed. Get the main model working first.
