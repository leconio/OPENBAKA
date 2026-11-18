# Changelog

## 0.4.2

- Add app experiences: save verified Android routes, offer one step at a time, and manage them under Settings → Data controls.
- Add local OCR + vision and per-app control modes, with PaddleOCR/Tesseract running on the host.
- Share the computer network over paired wireless debugging, prefer USB when both connections exist, and recover after reconnects.
- Pace taps, long presses, double taps and text input against device receipts, and report uncertain actions.
- Make remote H5 links use a self-hosted signaling service only; no public service is bundled.
- Publish the source under Apache-2.0 and remove private deployment records from the repository.

## 0.4.1

- Add phone and model readiness checks to the first-task screen.
- Preserve the queue and draft across Host failures. Recover damaged history from a local backup and pause the queue until the phone has been checked.
- Align desktop shortcuts, native menus and login status with Windows and macOS. Add text size, cache measurement, and cleanup of attachments used only by archived tasks.
- Add version and build information, a manual update check, and native package verification with signature and notarization requirements for distribution.
- Update production dependencies to address the advisories found in the release review.

## 0.4.0

- Separate desktop source from generated output: keep main, preload and renderer code under `apps/desktop/src`, group renderer features by purpose, and build the runnable application under `dist`.
- Replace TypeScript's adjacent JavaScript output with a bundled renderer and type checking without emission. Keep brand originals in `assets/brand`, generate shared runtime artwork during the build, and exclude source maps from installers.
- Organize shared modules, unit tests, acceptance fixtures, development tools and release checks into dedicated directories. Move packaging configuration to `config` and SDK inputs to an ignored runtime cache.
- Add source/build manifests, import and resource boundary checks, packaged dependency validation and a preview updater that verifies existing records and settings after restart.

## 0.3.13

- Remove redundant page introductions, repeated button instructions and About slogans/implementation prose. Keep contextual setup guidance, privacy details, errors and recovery. Model discovery shows feedback only when used; routine autosave success popups are removed.

## 0.3.12

- Remove the product logo and name from conversation headers and replies. Preserve conversation titles and channel origin labels.

## 0.3.11

- Remove maximum actions and execution duration settings, host-enforced limits and legacy stored values. Keep manual stop, takeover and the remaining auto-saved toggles.

## 0.3.10

- Remove the persistent Changes save automatically hints from General and Task settings. Keep automatic saving and transient saving, validation and failure feedback.

## 0.3.9

- Disable page text selection by dragging while retaining normal selection and editing inside text fields.
- Copy currently displayed diagnostic logs with the Copy logs button, without selecting their text first.

## 0.3.8

- Make View phone start screen updates automatically without pausing AI or enabling phone input. Continue updates after switching phones; move manual control into the more menu and show connection recovery inline.
- Reorganize phone details into identity, connection status and lock-screen settings, with separate secondary actions and a clear View screen action.
- Save, replace or remove each phone's encrypted PIN/password directly in its details. Preserve unsaved input and show validation, retry, offline, running-task and paused-unlock states in the same dialog.
- Use a saved credential when explicitly opening a locked phone's screen, then return to Home while keeping the physical screen off. Preserve an already-open app and avoid Home navigation during active tasks. Task-start unlock behavior remains available.

## 0.3.7

- Integrate Windows menus and navigation in a neutral title strip with native window controls, matching the supplied ChatGPT desktop reference.
- Add Back/Forward through pages, settings sections and conversations, with existing unsaved-form and autosave guards. Retain the OPENBAKA icon and wordmark.
- Add a rounded content frame, theme-aware window controls and bilingual accessible menu navigation. Keep task records and phone execution independent of view navigation.

## 0.3.6

- Replace the app icon with a generated black-and-white K monogram and add original OPENBAKA artistic lettering in the sidebar, empty-task header, assistant label and About page.
- Preserve transparent sources, exact generation prompts and source hashes. Export seven ICO sizes and adapt the wordmark to dark mode and compact sidebars.
- Enable Windows executable icon resource editing while keeping code signing disabled. Verify the actual EXE icon resources against the exported artwork.

## 0.3.5

- Add native OpenAI-compatible Chat Completions, OpenAI Responses and Claude Messages profiles, carried through DSH streaming, tool calls and image input.
- Add encrypted API keys and up to 20 independently enabled custom headers, authenticated model discovery, manual model IDs, capability controls and token budgets.
- Test replies and actual tool-call structure separately; retain saved secrets without exposing them in edit forms. Keep provider credentials out of DSH patches and child environments through a local authenticated transport relay.
- Add protocol fixtures, real native SDK tool/image loops and bilingual packaged UI checks. Cloud account acceptance remains separate.
- Move Help from the main sidebar into Settings immediately above About, preserving the existing guide and search.

## 0.3.4

- Replace phone connection help with one bilingual dialog for USB or wireless setup, developer options, device authorization, QR pairing and pairing-code fallback.
- Add manual unlock or per-phone password/PIN storage through the system encryption vault. Unlock only before tasks, with physical identity and screen-off checks; stop automatic retries after failure.
- Keep credentials out of model tools, task records and logs, and avoid sending Enter into an app after PIN auto-confirm.

## 0.3.3

- Fix application interface scale at 100% and reset legacy scale when a page loads.
- Remove the interface scale slider, native zoom menu actions, zoom IPC and renderer handlers. Block former zoom shortcuts, Control-wheel and pinch scaling.
- Keep screenshot-viewer enlargement and normal window resizing unchanged.

## 0.3.2

- Automatically save Task & permissions settings; remove its Save and Restore defaults buttons and the duplicate takeover help panel.
- Validate numeric fields independently, flush valid edits before navigation, and show persistence failures with retry.
- Verify file persistence, failure recovery, reload and both languages in the packaged desktop app.

## 0.3.1

- Keep continuous replies in one sidebar/history entry with the original conversation title. Opening an earlier saved turn displays the complete conversation and its current controls.
- Search all messages within each conversation. Rename and archive apply to the whole conversation; explicit New starts another session.
- Preserve existing messages and independent per-run phone, cancellation and skill snapshots. Add conversation regression and real model context/resume verification.

## 0.3.0

- Add a bilingual Skills library with creation, editing, search, enable/disable, deletion and native SKILL.md package import/export.
- Let new tasks automatically match enabled skills, use one selected skill, or opt out. Read instructions and text resources through host tools on demand.
- Freeze skill revisions at submission so library edits and deletion do not change queued tasks. Preserve task, phone and manual-control boundaries.
- Add library, host-gate, junction and desktop interaction checks plus a real DSH model-read verification. Attached scripts are reference text; price and flight workflows will be added separately.

## 0.2.0

- Add English and Simplified Chinese with system-language selection and saved preferences.
- Localize the renderer, native menus, dialogs, host messages, channel messages and help.
- Organize the desktop app under `apps/`, shared code and catalogs under `packages/`, and editable assets under `assets/`.
- Add catalog checks, localization tests, formatting, CI and contribution guidance.

## 0.1.2

- Add wireless QR pairing/discovery, current-screen attachments, same-session task updates, manual gestures, keyboard recovery and device checks.
- Keep active status and Stop visible above the composer at compact window sizes.

Measured results and remaining device or platform acceptance are recorded in test receipts under `artifacts/qa/`, which are not committed.
