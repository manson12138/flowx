#!/bin/bash
set -euo pipefail
verify_desktop() (
  local arch="$1" update="$2" work app
  work="$(mktemp -d "${RUNNER_TEMP:?}/flowx-$arch.XXXXXX")"
  hdiutil attach -readonly -nobrowse -mountpoint "$work/installer" "dist/release/Flowx-darwin-$arch.dmg"
  trap 'hdiutil detach "$work/installer"' EXIT
  test -L "$work/installer/Applications"
  ditto "$work/installer/Flowx.app" "$work/installed/Flowx.app"
  tar -xzf "dist/release/$update" -C "$work"
  for app in "$work/installed/Flowx.app" "$work/Flowx.app"; do
    codesign --verify --deep --strict "$app"
    if [[ ${FLOWX_VERIFY_DEVELOPER_ID:-false} == true ]]; then
      xcrun stapler validate "$app"
      spctl --assess --type execute "$app"
    fi
    FLOWX_EXPECT_ARCH="$arch" FLOWX_DESKTOP_APP="$app" node --test tests/cli-build.test.ts
  done
  diff -qr "$work/installed/Flowx.app" "$work/Flowx.app"
)
verify_desktop arm64 Flowx.app.tar.gz
verify_desktop x64 Flowx-x64.app.tar.gz
