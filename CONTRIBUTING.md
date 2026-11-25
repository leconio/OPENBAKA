# Contributing

Thanks for helping. Open an issue before large changes so the approach can be agreed first.

## Setup

Use Node **24.22.1** from `.nvmrc` and npm from the same installation. Windows builds natively; WSL is not required.

See the [build and run guide](docs/build-and-run.en.md) for SDK setup, raw build outputs, and packaging commands.

```sh
npm ci
npm run check
npm start
```

`check` runs type checking, i18n catalog coverage, release metadata checks, unit tests, the build and structure checks. `npm run format` formats source; `npm run format:check` verifies it.

Desktop code lives in `apps/desktop/src/`; the host and shared modules in `packages/`; runnable output is generated into `dist/`; packaging config is in `config/`. See [project structure](docs/project-structure.md) and [command entry points](scripts/README.md). Keep user data, credentials, SDK binaries, generated images, screenshots and installers out of Git.

## UI text

Call `t('domain.semanticKey', parameters)` with a stable semantic key and add the same key to `packages/i18n/locales/en/` and `packages/i18n/locales/zh-CN/`. Keys never contain user copy. Keep placeholders named and identical between languages. Do not translate user text, model answers, device content, aliases or external error payloads by searching rendered HTML. Run `npm run check:i18n` after changing text.

## Release metadata

The repository, version, download state, support contact and privacy revision come from `site/site.config.json`. The default support channel is GitHub Issues. Set the HTTPS origin when hosting the site. Run `npm run release:info` after editing. `npm run check:release` verifies the generated app copies.

## Testing

`npm run verify:ui:zh` and `npm run verify:ui:en` use isolated illustrative data without model or phone calls. Real phone, model and channel checks require their own explicit scope and a device you are authorized to operate. Keep the phone's physical screen off during automation. A mock or fixture result never proves a real phone outcome.

The live acceptance scripts contain a `SERIAL` placeholder. Set the serial of your own authorized test device where the script accepts `KAKA_TEST_SERIAL`, and set `KAKA_SCRCPY_EXE` to your scrcpy executable. Never commit real device serials or local machine paths.

## Packaging

Run `npm run runtime:download`, `npm run build:network`, `npm run build:p2p` and `npm run build:android`, then use `npm run package:win` or `npm run package:mac` on the target platform. See the README for SDK and signing requirements.

## Security

Do not include credentials, private keys, user data, real chat logs, screenshots with personal content or deployment secrets in issues, pull requests or test fixtures. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).
