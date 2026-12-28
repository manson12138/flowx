#!/bin/bash
set -euo pipefail
out="${1:?Pass the release directory}"
verify_desktop() (
  local arch="$1" update="$2" work app
  work="$(mktemp -d "${TMPDIR:-/tmp}/flowx-$arch.XXXXXX")"
  hdiutil attach -readonly -nobrowse -mountpoint "$work/installer" "$out/Flowx-darwin-$arch.dmg"
  trap 'hdiutil detach "$work/installer" && rm -rf "$work"' EXIT
  test -L "$work/installer/Applications"
  ditto "$work/installer/Flowx.app" "$work/installed/Flowx.app"
  tar -xzf "$out/$update" -C "$work"
  for app in "$work/installed/Flowx.app" "$work/Flowx.app"; do
    codesign --verify --deep --strict "$app"
    spctl --assess --type execute "$app"
    FLOWX_VERIFY_DEVELOPER_ID=true FLOWX_EXPECT_ARCH="$arch" FLOWX_DESKTOP_APP="$app" node --test tests/cli-build.test.ts
  done
  diff -qr "$work/installed/Flowx.app" "$work/Flowx.app"
)
for arch in arm64 x64; do
  FLOWX_EXPECT_ARCH="$arch" FLOWX_CLI_ARCHIVE="$out/flowx-cli-darwin-$arch.tar.gz" node --test tests/cli-build.test.ts
done
verify_desktop arm64 Flowx.app.tar.gz
verify_desktop x64 Flowx-x64.app.tar.gz
