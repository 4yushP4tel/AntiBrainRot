#!/usr/bin/env bash
# One-command local run: checks Node, installs deps, builds, opens Chromium with the extension.
# Minimal version from Step 1; Step 7 adds --browser chromium|chrome|manual and --test.
set -euo pipefail
cd "$(dirname "$0")/.."
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<22||(a===22&&b<4)) { console.error("Node >=22.4 required, found "+process.version); process.exit(1); }'
[ -d node_modules ] || npm install
npm run build
exec node scripts/launch-chromium.mjs
