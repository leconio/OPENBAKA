# Assets

`brand/source/icon.png` and `brand/source/wordmark.png` are the original generated OPENBAKA artwork. The owner requested a black-and-white app icon and artistic lettering. The exact built-in `image_gen` prompts, generation date and source hashes are recorded in `brand/generation.json`.

`npm run build` uses `scripts/build/brand-assets.mjs` to export the icon at 16, 24, 32, 48, 64, 128 and 256 pixels into a Windows ICO, plus a 256px PNG for the window, tray and renderer. Area resampling preserves alpha; the wordmark is cropped to its optical bounds with padding. Original artwork stays unchanged. Generated files live only under `dist/apps/desktop/resources/`; the renderer, window and tray share those assets.

The wordmark is used in the sidebar and About page. Conversation headers and assistant replies do not show product artwork or the app name. Its black-on-transparent image is inverted in the dark theme. Native menus, window titles and notifications retain the readable text name. Windows executable resource editing stays enabled while code signing remains disabled, so the built EXE receives the new icon without requiring signing credentials.

Interface icons are authored SVG paths in the renderer. Runtime binaries and their licenses are cached under `.cache/runtime/<platform-architecture>/` and staged into `dist/runtime/`; screenshots, installers and verification receipts belong under the ignored `artifacts/` directory.
