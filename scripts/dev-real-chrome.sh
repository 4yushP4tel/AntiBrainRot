#!/usr/bin/env bash
# Dev build with auto-reload for the user's real Chrome (no browser auto-launch).
# Minimal version from Step 1; Step 7 adds the full UX.
set -euo pipefail
cd "$(dirname "$0")/.."
DEV_DIR="$(node --input-type=module -e "import { DEV_DIR } from './scripts/paths.mjs'; console.log(DEV_DIR)")"
cat <<MSG
AntiBrainRot dev build (auto-reload) -> ${DEV_DIR}
One-time setup in Chrome: chrome://extensions -> enable Developer mode -> Load unpacked -> select the folder above.
After that, edits rebuild and the extension reloads automatically. Press Ctrl+C to stop.
MSG
ABR_NO_BROWSER=1 exec npx wxt "$@"
