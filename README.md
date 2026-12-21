# AntiBrainRot

A Chrome extension that hides YouTube thumbnails and distractions and enforces daily and per-session time limits.

## Quick start

Needs Node 22.4 or newer (`nvm use` picks the version in `.nvmrc`).

```bash
npm ci
npm run install-local   # builds, checks and copies the extension to ~/AntiBrainRot-extension
```

Then, one time: `chrome://extensions` > **Developer mode** on > **Load unpacked** > select `~/AntiBrainRot-extension`.
After updates, run `npm run install-local` again and click reload on the AntiBrainRot card.

To try it in a separate browser window instead: `npm run start` (see `npm run start -- --help`).

## Docs

- [docs/main.md](docs/main.md): architecture and tech stack (components, data model, time counting, limits, blocking, build flavours).
- [docs/architecture.html](docs/architecture.html): the same as diagrams; open the file in Chrome (works offline).
- [docs/HOW_TO.md](docs/HOW_TO.md): run it locally (daily use, development, test browsers) and deploy it (Chrome Web Store, GitHub Release).
- [docs/TESTING.md](docs/TESTING.md): unit, e2e and live tests, test hooks, the real-Chrome checklist, CI.
- [docs/PRIVACY.md](docs/PRIVACY.md): privacy policy (no data collected or transmitted).
- [docs/PLAN.md](docs/PLAN.md): plan, build steps and status.
- [docs/SELECTORS.md](docs/SELECTORS.md): YouTube selectors used for hiding.
