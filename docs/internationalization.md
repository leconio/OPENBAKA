# Internationalization

The interface supports `zh-CN`, `en` and a saved `system` preference. Chinese system variants resolve to Simplified Chinese; other system languages resolve to English. Settings are validated before saving. Dates use the resolved locale.

## Keys and catalogs

Messages use stable semantic keys, never source-language copy. Import `t` as `tr` in application code:

```js
import { t as tr } from '../../../packages/i18n/src/index.mjs';

tr('desktop.schedules.taskName');
tr('share.status.direct', { p0: 'IPv6 TCP' });
```

Add every key to both catalogs. Catalogs are split by area under `packages/i18n/locales/{en,zh-CN}/`:

- `common.mjs` — labels shared by more than one area.
- `desktop.mjs` — Electron main process and renderer.
- `host.mjs` — execution host and channel messages.
- `shared.mjs` — device events, channel definitions and builtin workflow copy.
- `share.mjs` — the guest H5 share page.

`packages/i18n/src/index.mjs` merges the full set for desktop and host. `packages/i18n/src/share.mjs` loads only `common` + `share` so the H5 bundle stays small. `packages/i18n/package.json` exposes both entry points. The Go P2P host serves its own `owner-i18n.js` catalog for the owner page.

Keys use lower camel case and dots: `<area>.<feature>.<name>`. Keep keys stable when copy changes. Placeholders are named (`{p0}`, `{p1}`) and must match between languages. Interpolation happens once; values containing message-like text or braces are not translated again.

## Language selection

- Desktop and host use the saved `settings.language` value or `system`.
- The guest H5 page resolves, in order: saved `kakabaka:p2p:language`, `?lang=`, then `navigator.language`. A compact EN/中文 button switches live and saves the choice.
- The owner page uses the same stored preference and `?lang=`, with a toggle in the header.

## Dynamic and server text

Dynamic identifiers (device event definitions, channel definitions, builtin workflow titles) store keys, and the renderer translates them at display time. HTTP APIs that serve the H5 page return stable `code` values such as `share.error.wrongPassword`; the viewer translates the code and falls back to the human-readable message. The Go owner page maps legacy server state and error strings to keys in `owner-i18n.js`.

Only authored messages are translated. Task text, model results, phone content, device aliases and external error bodies stay unchanged. HTML contexts still escape dynamic values at the existing rendering boundary.

## Checks

`npm run check:i18n` scans every `t()`/`tr()` call, requires a semantic key, and verifies both catalogs have the same keys, non-empty copy, identical placeholders and no untranslated Chinese in English. `tests/unit/i18n.test.mjs` covers lookup, fallback and locale resolution. Desktop verification checks live language switching, persistence after reload, native menus, light/dark themes, dialogs and compact windows in both languages. H5 acceptance checks the share page in both languages. These fixtures do not establish new real-phone or WeChat acceptance.
