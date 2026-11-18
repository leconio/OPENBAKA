# Security policy

## Supported versions

Security fixes target the `main` branch. Release tags receive fixes only when a maintainer publishes a new release for them.

## Reporting a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/leconio/OPENBAKA/security/advisories/new) for suspected vulnerabilities. If the private form is unavailable, ask the maintainer for a private channel before sharing details.

Include:

- affected version or commit, build ID and platform;
- a minimal reproduction or proof of concept;
- the impact you believe is possible;
- whether the issue requires a malicious website, a connected channel account, a paired phone, administrator access or a modified local configuration.

We will acknowledge the report as soon as practical and coordinate a fix and disclosure date. This is a volunteer project; no bounty is offered.

## In scope

- The desktop app, including the Host, IPC boundary, renderer, local storage and update checks.
- The P2P signaling broker, H5 viewer and native Go host, including room binding, ticket handling and remote control authorization.
- The Android companion app and the phone network-sharing tunnel.
- Credential storage, request signing, file and attachment handling, and anything that could leak one user's data to another process, website or remote viewer.

## Out of scope

- Vulnerabilities in third-party model providers, chat platforms, adb, scrcpy, Electron or bundled dependencies that are already publicly known and fixed upstream.
- Risks from running a self-hosted broker insecurely, such as exposing it without TLS, using weak keys or sharing the host key.
- Account bans, rate limits or terms-of-service enforcement by apps you automate.
- Social engineering, physical access to an unlocked computer or a compromised OS.
- Testing against devices, accounts or servers you do not own or have permission to test.

Do not run denial-of-service tests, automated scanning against public deployments, or tests that affect other users. If you need a live broker for testing, deploy your own.
