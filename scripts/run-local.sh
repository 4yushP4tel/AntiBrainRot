#!/usr/bin/env bash
# One-command local run: checks Node, installs dependencies when needed, builds, then opens a browser
# (or prints the Load unpacked steps). Run `npm run start -- --help` for the options.
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: npm run start -- [--browser chromium|chrome|manual] [--test] [--help]
   or: bash scripts/run-local.sh [options]   (works from any folder)

Checks Node (22.4 or newer), runs `npm ci` when node_modules is missing or does not match
package-lock.json, builds AntiBrainRot, then:

  --browser chromium  (default) Opens Playwright's Chromium in a window with the extension loaded and
                      youtube.com open. Profile: .profiles/chromium (kept between runs).
                      Stays running until you close the window (or press Ctrl+C).
  --browser chrome    Runs `npm run dev`: the WXT dev server with auto-reload, which opens Google Chrome
                      with its own profile (.profiles/wxt-chrome). Stop with Ctrl+C.
  --browser manual    Builds and prints the folder to load with Load unpacked in your own Chrome.
  --test              Test flavour: the e2e build (manifest name "AntiBrainRot (DEV)"), whose settings page
                      accepts limits in seconds and has a Developer panel. Not for daily use.
                      With --browser chrome it changes nothing (the dev server build already accepts seconds).
  -h, --help          Shows this help.

For daily use in your own Chrome with nothing running in the background, use `npm run install-local`.
USAGE
}

die() {
  echo "run-local: $*" >&2
  exit 1
}

browser=chromium
test_flavour=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --browser)
      [[ $# -ge 2 ]] || die "--browser needs a value: chromium, chrome or manual"
      browser="$2"
      shift 2
      ;;
    --browser=*)
      browser="${1#--browser=}"
      shift
      ;;
    --test) test_flavour=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done
case "$browser" in
  chromium | chrome | manual) ;;
  *) die "unknown browser '$browser' (use chromium, chrome or manual)" ;;
esac

# Repo root, whatever the caller's working directory is.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

command -v node >/dev/null 2>&1 || die "Node.js is not installed (need 22.4 or newer; the repo pins $(cat .nvmrc 2>/dev/null || echo 24) in .nvmrc)"
node -e 'const [a, b] = process.versions.node.split(".").map(Number); if (a < 22 || (a === 22 && b < 4)) { console.error("run-local: Node >= 22.4 required, found " + process.version + " (try `nvm use`)"); process.exit(1); }'

# Dependencies: `npm ci` (clean install from the lockfile) only when node_modules is missing or stale.
if [[ -f package-lock.json ]]; then
  if reason="$(node scripts/deps-check.mjs)"; then
    echo "run-local: dependencies up to date, skipping npm ci"
  else
    echo "run-local: ${reason}, running npm ci"
    npm ci
  fi
elif [[ ! -d node_modules ]]; then
  echo "run-local: no package-lock.json and no node_modules, running npm install"
  npm install
fi

dir_of() {
  node --input-type=module -e "import * as p from './scripts/paths.mjs'; console.log(p['$1'])"
}

if [[ "$browser" == chrome ]]; then
  if [[ "$test_flavour" == 1 ]]; then
    echo "run-local: --test has no effect with --browser chrome (the dev build already accepts seconds)"
  fi
  echo "run-local: starting the WXT dev server (builds $(dir_of DEV_DIR) and opens Chrome). Ctrl+C to stop."
  exec npm run dev
fi

if [[ "$test_flavour" == 1 ]]; then
  npm run build:e2e
  ext_dir="$(dir_of E2E_DIR)"
  card="AntiBrainRot (DEV)"
else
  npm run build
  ext_dir="$(dir_of PROD_DIR)"
  card="AntiBrainRot"
fi

if [[ "$browser" == manual ]]; then
  cat <<MSG

Built: ${ext_dir}

Load it into your own Chrome (one time):
  1. Open chrome://extensions (type it in the address bar).
  2. Turn on "Developer mode" (top right).
  3. Click "Load unpacked" and select the folder above.
     macOS: .output is a hidden folder. In the file dialog press Cmd+Shift+G, paste the path above and press Enter
     (or press Cmd+Shift+. to show hidden files).
  4. Open or refresh a YouTube tab.

After a rebuild, click the reload icon on the "${card}" card in chrome://extensions.
Keep only one AntiBrainRot build enabled at a time.
Tip: for daily use, \`npm run install-local\` copies the build to a visible folder (~/AntiBrainRot-extension).
MSG
  exit 0
fi

# chromium
launch_args=()
[[ "$test_flavour" == 1 ]] && launch_args+=(--test)
exec node scripts/launch-chromium.mjs "${launch_args[@]+"${launch_args[@]}"}"
