# OPENBAKA website and docs

The static site publishes the project overview, downloads, guides, privacy page and the bilingual user documentation. It is independent of the Electron build and the Android app.

## Build and check

From the repository root with dependencies installed:

```sh
npm run site:build
npm run site:check
npm run site:serve
```

The preview is served at `http://127.0.0.1:4180/`; set `KAKA_SITE_PORT` to change it. Only `site/dist` is served.

`site/tools/check.mjs` validates local links, fragments, images, language alternates and the sitemap. Marketing pages contain no executable JavaScript. Documentation pages load one same-origin module for search and prompt copying. There is no analytics, account system, form backend or remote search service.

## Content

- `src/overview.mjs`: homepage, task examples and guides.
- `src/content.mjs`: supporting bilingual copy.
- `src/style.css`: website-only styles.
- `docs/en/` and `docs/zh/`: fifteen matching chapters. Front matter needs `title`, `description` and `updated`; `navTitle` is optional.
- `site.config.json`: publisher, support address, canonical origin, version and availability.
- `assets/`: optimized screenshots with provenance sidecars.

`site.config.json` is also the source for the app's release metadata. After editing it, run `npm run release:info` at the repository root and commit both generated files. In-app help and site links use `origin`, so set it to the address where you publish this site, or leave the placeholder and adjust the help links.

## Deploy

Build with `npm run site:build`, then upload the contents of `site/dist` to any static host. The included `_headers` file is for Cloudflare Pages; other hosts need equivalent `Content-Security-Policy` and cache headers. All URLs are root-relative and versioned assets use content hashes.

Cloudflare Pages example:

```sh
wrangler pages deploy site/dist --project-name your-site
```

The optional Pages function in `src/worker.mjs` restricts the site to one custom hostname. Set `PUBLIC_HOST` in the Pages project to enable that check; without it, all hostnames are served.

Do not put credentials, user data, acceptance evidence or installers in `site/dist`.

## Images

Screenshots are captures of the app using isolated synthetic data, not mockups or live-task evidence. Refresh them from a verified build with:

```powershell
$env:KAKA_SITE_APP_EXE = 'absolute path to OPENBAKA.exe'
npm run site:capture
```

Review each image and its `*.json` provenance sidecar before publishing.
