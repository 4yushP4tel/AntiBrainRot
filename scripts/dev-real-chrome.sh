#!/usr/bin/env bash
# Dev build with auto-reload for your real Chrome (no browser auto-launch). Works from any folder.
# Extra arguments are passed to `wxt`. See docs/HOW_TO.md, way B.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
DEV_DIR="$(node --input-type=module -e "import { DEV_DIR } from './scripts/paths.mjs'; console.log(DEV_DIR)")"
cat <<MSG
AntiBrainRot dev build (auto-reload) -> ${DEV_DIR}
One-time setup in Chrome: chrome://extensions -> enable Developer mode -> Load unpacked -> select the folder above.
  macOS: .output is hidden; in the file dialog press Cmd+Shift+G and paste the path.
After that, edits rebuild and the extension reloads automatically. Press Ctrl+C to stop.
After restarting this server, click reload on the "AntiBrainRot (DEV)" card once.
Turn off the production AntiBrainRot card while developing (only one build should run).
MSG
ABR_NO_BROWSER=1 exec npx wxt "$@"
