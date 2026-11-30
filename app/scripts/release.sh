#!/usr/bin/env bash
# Build the downloadable release artifacts — the "give someone one file" path:
#
#   bash app/scripts/release.sh            # both platforms
#   bash app/scripts/release.sh linux      # just the Linux AppImage (x64)
#   bash app/scripts/release.sh mac        # just the macOS zips (arm64 + x64)
#
# Deposits into app/dist-release/:
#   greenhouse-<version>-linux-x86_64.AppImage
#   greenhouse-<version>-mac-arm64.zip     (Apple Silicon)
#   greenhouse-<version>-mac-x64.zip       (Intel)
#
# Each artifact is the whole product: the Electron app with the orchestrator
# staged under resources/, which the packaged app runs with its own binary in
# ELECTRON_RUN_AS_NODE mode (src/main/orchestrator-client.ts). A machine that
# downloads one needs git and rootless Docker — but no Node, Bun, or checkout.
#
# Build-host needs: bun + npm + node (the repo's normal toolchain), `zip`, and
# network on the first run (electron-builder fetches the per-platform Electron
# dists; this script fetches rcodesign, below, unless it's already on PATH).
#
# The macOS bundles are ad-hoc signed with rcodesign (a from-Linux
# implementation of Apple code signing). Not optional polish: packaging edits
# the bundle electron ships, which breaks its signature's resource seal, and
# Apple Silicon refuses to launch a bundle in that state ("app is damaged").
# Re-sealing ad-hoc makes it launchable; being unsigned-by-an-identified-
# developer, Gatekeeper still wants a one-time System Settings → Privacy &
# Security → "Open Anyway" from the human who downloads it. Signing with a real
# Developer ID certificate (+ notarization) would remove that step too;
# rcodesign supports both from Linux when there's a certificate to do it with.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

TARGET="${1:-all}"
case "$TARGET" in linux | mac | all) ;; *)
  echo "usage: $0 [linux|mac]" >&2
  exit 2
  ;;
esac

RCODESIGN_VERSION=0.29.0
RCODESIGN_BASE="https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F${RCODESIGN_VERSION}"

# rcodesign from PATH, else a per-user cached download (verified against the
# checksum published beside the release asset).
rcodesign_bin() {
  if command -v rcodesign >/dev/null 2>&1; then
    command -v rcodesign
    return
  fi
  local plat
  case "$(uname -sm)" in
    'Linux x86_64') plat=x86_64-unknown-linux-musl ;;
    'Linux aarch64') plat=aarch64-unknown-linux-musl ;;
    'Darwin '*) plat=macos-universal ;;
    *)
      echo "no rcodesign on PATH and no prebuilt for $(uname -sm) — install it (cargo install apple-codesign) and re-run" >&2
      return 1
      ;;
  esac
  local name="apple-codesign-${RCODESIGN_VERSION}-${plat}"
  local cache="${XDG_CACHE_HOME:-$HOME/.cache}/greenhouse-release"
  local bin="$cache/$name/rcodesign"
  if [ ! -x "$bin" ]; then
    echo "fetching rcodesign ${RCODESIGN_VERSION} (${plat})..." >&2
    mkdir -p "$cache"
    (
      cd "$cache"
      curl -fsSL -o "$name.tar.gz" "$RCODESIGN_BASE/$name.tar.gz"
      curl -fsSL -o "$name.tar.gz.sha256" "$RCODESIGN_BASE/$name.tar.gz.sha256"
      if command -v sha256sum >/dev/null 2>&1; then
        sha256sum -c "$name.tar.gz.sha256" >&2
      else
        shasum -a 256 -c "$name.tar.gz.sha256" >&2
      fi
      tar -xzf "$name.tar.gz"
      rm "$name.tar.gz" "$name.tar.gz.sha256"
    )
  fi
  echo "$bin"
}

echo "== app bundle"
bun install
bun run build

# Stage the orchestrator for electron-builder's extraResources: the runtime
# tree (bin + src + prompts + the sandbox image sources) plus its production
# node_modules, resolved fresh from the lockfile. test/, scripts/ (bench
# harnesses) and the typecheck config have no business in a shipped app.
# The extra orchestrator/ level is deliberate — see electron-builder.yml's
# extraResources note.
#
# The lockfile is the workspace root's, so the production install runs in a
# scratch copy of the workspace manifests, filtered to the orchestrator and
# with the hoisted linker: the default isolated linker keeps every package
# under node_modules/.bun and symlinks to it, which a copied tree loses. The
# hoisted layout is one plain directory that ships as is, minus the workspace
# link bun adds for the orchestrator package itself.
echo "== orchestrator stage"
STAGE=.orchestrator-stage/orchestrator
rm -rf .orchestrator-stage
mkdir -p "$STAGE"
cp -R "$REPO_ROOT/orchestrator/bin" "$REPO_ROOT/orchestrator/src" \
  "$REPO_ROOT/orchestrator/prompts" "$REPO_ROOT/orchestrator/sandbox" \
  "$REPO_ROOT/orchestrator/package.json" \
  "$STAGE/"
DEPS="$(mktemp -d)"
mkdir -p "$DEPS/app" "$DEPS/orchestrator"
cp "$REPO_ROOT/package.json" "$REPO_ROOT/bun.lock" "$DEPS/"
cp "$REPO_ROOT/app/package.json" "$DEPS/app/"
cp "$REPO_ROOT/orchestrator/package.json" "$DEPS/orchestrator/"
(cd "$DEPS" && bun install --production --frozen-lockfile --ignore-scripts \
  --filter greenhouse-orchestrator --linker hoisted)
rm -rf "$DEPS/node_modules/greenhouse-orchestrator" "$DEPS/node_modules/.bin"
mv "$DEPS/node_modules" "$STAGE/node_modules"
rm -rf "$DEPS"

# Greenhouse's own MIT license, plus the copyright and license texts every
# bundled dependency and font requires to travel with the binary. Written into
# the stage's root, so electron-builder's extraResources puts them under
# resources/. Electron's own two notice files are copied there too:
# electron-builder keeps them beside the Linux binary but drops them from a mac
# bundle, where Electron's zip has them outside the .app. They come from the
# host's Electron, which is the same version as every target's.
echo "== third-party notices"
cp ../LICENSE .orchestrator-stage/LICENSE.txt
node scripts/third-party-notices.mjs .orchestrator-stage/THIRD-PARTY-NOTICES.txt "$STAGE"
cp node_modules/electron/dist/LICENSE .orchestrator-stage/LICENSE.electron.txt
cp node_modules/electron/dist/LICENSES.chromium.html .orchestrator-stage/

VERSION="$(node -p "require('./package.json').version")"
EB=(node_modules/.bin/electron-builder --publish never)

if [ "$TARGET" = linux ] || [ "$TARGET" = all ]; then
  echo "== linux (AppImage x64)"
  "${EB[@]}" --linux --x64
fi

if [ "$TARGET" = mac ] || [ "$TARGET" = all ]; then
  echo "== mac (arm64 + x64)"
  command -v zip >/dev/null 2>&1 || {
    echo "'zip' is required to pack the mac bundles (it preserves the .app's symlinks) — install it and re-run" >&2
    exit 1
  }
  RCODESIGN="$(rcodesign_bin)"
  "${EB[@]}" --mac --arm64 --x64
  for appdir in dist-release/mac*/Greenhouse.app; do
    dir="$(dirname "$appdir")"
    case "$(basename "$dir")" in
      mac) arch=x64 ;;
      mac-*) arch="${dir##*mac-}" ;;
    esac
    echo "== sign + zip ($arch)"
    "$RCODESIGN" sign "$appdir" >/dev/null
    out="greenhouse-${VERSION}-mac-${arch}.zip"
    rm -f "dist-release/$out"
    (cd "$dir" && zip -qry "../$out" Greenhouse.app)
  done
fi

echo
echo "== artifacts"
ls -lh dist-release/greenhouse-* | awk '{print $5, $9}'
