---
title: Web search and downloads
navTitle: Web
description: How a public page is read, how to check a download, and three failures already observed.
updated: 2026-11-13
---

# Web search and downloads

There is no separate search provider and no download manager. The assistant requests public URLs from the computer with the built-in Node runtime. How long a script may run is in [Files and scripts](/docs/files/). A login wall, a CAPTCHA, or a page that needs a full browser often comes back as the login page or an empty shell.

On 9 November 2026, four tasks ran on a Windows 0.4.1 development build through a local Ollama entry to DeepSeek V4.1 Flash in the cloud, against public sites. The three failures below were recorded then. Another model or another site can still produce them.

## Search

> Search the web for "Python PEP 20 Tim Peters", give titles and URLs, then open the official result and check the author. Fetch the page. Do not answer from memory.

Ask it to open the original page. A search snippet is not evidence. That run returned results, and the final answer copied one URL wrong.

## Read a page

> Read https://www.iana.org/help/example-domains , say what the page is for, and include the URL that was actually fetched.

The HTML from that run matched a separately fetched original file by SHA-256. If you need to check it yourself, ask for the original HTML as a file.

## Download a file

> Download this PDF and send the file back: https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf . Confirm the contents are a PDF.

Open the attachment and look at the type and the contents, not only the extension. That run first returned an HTML challenge page stored as `dummy.pdf`. After a retry returned a real PDF, the earlier file with the same name was still in the conversation.

## Failures already seen

| What you see | Why | Then |
| --- | --- | --- |
| A short line says it cannot reach the network or send a file, then a result appears | The short status line misstated the capability | Read the final answer and the process view |
| A search link does not open or the page is wrong | The answer copied a URL incorrectly | Open the original result |
| A downloaded file does not open | An error page was stored under the requested extension | Read the file contents, then fetch it again |

Large files, resumed downloads, parallel downloads, and signed-in sites were not part of that run.
