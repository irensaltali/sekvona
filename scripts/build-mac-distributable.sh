#!/usr/bin/env bash
#
# Build a macOS DMG and ZIP that can be copied to another Mac for testing.
#
# Usage:
#   yarn dist:mac          # build for this Mac's architecture
#   yarn dist:mac arm64    # build for Apple Silicon
#   yarn dist:mac x64      # build for Intel

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DESKTOP_DIR="$ROOT_DIR/apps/desktop"
BRAND_NAME="$(node -p "require('$ROOT_DIR/branding/brand.json').name")"
ARCH="${1:-$(uname -m)}"

case "$ARCH" in
  arm64) ;;
  x64 | x86_64) ARCH="x64" ;;
  -h | --help)
    sed -n '2,9p' "$0"
    exit 0
    ;;
  *)
    echo "error: unsupported architecture '$ARCH' (use arm64 or x64)" >&2
    exit 2
    ;;
esac

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: macOS distributables must be built on macOS" >&2
  exit 1
fi

if ! command -v yarn >/dev/null 2>&1; then
  echo "error: Yarn is required; run 'corepack enable' first" >&2
  exit 1
fi

builder_config=(--publish never)
if [[ "${SEKVONA_MAC_RELEASE:-0}" == 1 ]]; then
  command -v asc >/dev/null || { echo "error: asc is required for notarization" >&2; exit 1; }
  identity="${CSC_NAME:-}"
  # A configured fingerprint selects between certificates during rotation.
  if [[ -z "$identity" ]]; then
    identity="$(security find-identity -v -p codesigning | awk '
      /"Developer ID Application: .*\(R69D8UY83Z\)"/ { count++; fingerprint = $2 }
      END { if (count == 1) print fingerprint }
    ')"
  fi
  if [[ ! "$identity" =~ ^[[:xdigit:]]{40}$ ]] ||
    ! security find-identity -v -p codesigning | awk -v id="$identity" '
      toupper($2) == toupper(id) && /"Developer ID Application: .*\(R69D8UY83Z\)"/ { found = 1 }
      END { exit !found }
    '; then
    echo "error: set CSC_NAME to the SHA-1 of a Developer ID Application identity in the local Keychain" >&2
    exit 1
  fi
  identity="$(printf '%s' "$identity" | tr '[:lower:]' '[:upper:]')"
  export CSC_NAME="$identity"
  asc --profile irensaltali_key notarization list --limit 1 >/dev/null
  export SEKVONA_MAC_RELEASE_ARCH="$ARCH"
  builder_config+=(--config.mac.identity="$identity" --config.mac.hardenedRuntime=true --config.forceCodeSigning=true
    --config.extraMetadata.sekvonaSignedMacUpdates=true)
elif [[ ! -d "$ROOT_DIR/node_modules" ]]; then
  echo "error: dependencies are missing; run 'yarn install' first" >&2
  exit 1
fi

RELEASE_DIR="$DESKTOP_DIR/release"
BUNDLE_DIR="$ROOT_DIR/dist/macos-$ARCH"
DMG_NAME="${BRAND_NAME}-mac-$ARCH.dmg"
ZIP_NAME="${BRAND_NAME}-mac-$ARCH.zip"

echo "Building ${BRAND_NAME} for macOS $ARCH..."

rm -f "$RELEASE_DIR/$DMG_NAME" "$RELEASE_DIR/$ZIP_NAME"
rm -rf "$BUNDLE_DIR"
mkdir -p "$BUNDLE_DIR"

# The previous package run removes apps/desktop/node_modules/@multizen so
# electron-builder cannot follow workspace symlinks outside the app directory.
# Restore those links before Vite resolves the workspace imports. This also
# makes consecutive `yarn dist:mac` runs work without a manual reinstall.
yarn install --immutable

node "$DESKTOP_DIR/scripts/kopia/prepare-kopia.mjs" --arch="$ARCH"

# Production and development builds share apps/desktop/out. A stale dev watcher
# or an interrupted prior build can leave only part of that tree behind, which
# electron-builder reports later as a missing ASAR entry. Start clean and verify
# all three Electron entry points before packaging.
rm -rf "$DESKTOP_DIR/out"
yarn workspace @multizen/desktop exec electron-vite build

required_outputs=(
  "$DESKTOP_DIR/out/main/index.js"
  "$DESKTOP_DIR/out/preload/index.mjs"
  "$DESKTOP_DIR/out/renderer/index.html"
)
for output in "${required_outputs[@]}"; do
  if [[ ! -f "$output" ]]; then
    echo "error: production build did not create $output" >&2
    echo "Stop any running dev server for this checkout, then retry." >&2
    exit 1
  fi
done

node "$DESKTOP_DIR/scripts/strip-workspace-symlinks.cjs"
yarn workspace @multizen/desktop exec electron-builder --mac --"$ARCH" "${builder_config[@]}"

if [[ "${SEKVONA_MAC_RELEASE:-0}" == 1 ]]; then
  dmg="$RELEASE_DIR/$DMG_NAME"
  test -f "$dmg"
  test -f "$RELEASE_DIR/$ZIP_NAME"
  codesign --force --sign "$identity" --timestamp "$dmg"
  asc --profile irensaltali_key notarization submit --file "$dmg" --wait
  # Stapling can replace the DMG file. Verify the ticket on the final disk image.
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
  codesign --verify --strict "$dmg"
  spctl --assess --type open --context context:primary-signature "$dmg"
fi

for artifact in "$DMG_NAME" "$ZIP_NAME"; do
  if [[ ! -f "$RELEASE_DIR/$artifact" ]]; then
    echo "error: expected artifact was not created: $RELEASE_DIR/$artifact" >&2
    exit 1
  fi
  cp "$RELEASE_DIR/$artifact" "$BUNDLE_DIR/"
done

if [[ "${SEKVONA_MAC_RELEASE:-0}" == 1 ]]; then
  # Stapling modifies the DMG after electron-builder calculates its checksum.
  # Squirrel updates use the signed ZIP, which is already final at that point.
  node --input-type=module - "$RELEASE_DIR/latest-mac.yml" "$BUNDLE_DIR/latest-mac.yml" "$ZIP_NAME" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
import { parse, stringify } from "yaml";

const [, , source, destination, name] = process.argv;
const feed = parse(readFileSync(source, "utf8"));
const zip = feed.files.find((file) => file.url === name);
if (!zip) throw new Error(`Missing update ZIP ${name} in ${source}`);
writeFileSync(destination, stringify({ ...feed, files: [zip], path: zip.url, sha512: zip.sha512 }));
JS
  if [[ -f "$RELEASE_DIR/$ZIP_NAME.blockmap" ]]; then
    cp "$RELEASE_DIR/$ZIP_NAME.blockmap" "$BUNDLE_DIR/"
  fi
fi

(
  cd "$BUNDLE_DIR"
  shasum -a 256 "$DMG_NAME" "$ZIP_NAME" > SHA256SUMS
)

if [[ "${SEKVONA_MAC_RELEASE:-0}" == 1 ]]; then
  cat > "$BUNDLE_DIR/INSTALL.txt" <<EOF
${BRAND_NAME} signed and notarized build for macOS $ARCH

Open $DMG_NAME, drag ${BRAND_NAME} into Applications, then open it from there.
You can also extract $ZIP_NAME and move the app to Applications.

To verify the copied files:

   shasum -a 256 -c SHA256SUMS
EOF
else
  cat > "$BUNDLE_DIR/INSTALL.txt" <<EOF
${BRAND_NAME} test build for macOS $ARCH

1. Open $DMG_NAME and drag ${BRAND_NAME} into Applications.
2. Because this test build is not Apple-notarized, run:

   xattr -cr /Applications/${BRAND_NAME}.app

3. Open ${BRAND_NAME} from Applications.

To verify the copied files:

   shasum -a 256 -c SHA256SUMS
EOF
fi

echo
echo "Distributable bundle created:"
echo "  $BUNDLE_DIR"
echo
echo "Copy that folder to the other Mac and follow INSTALL.txt."
