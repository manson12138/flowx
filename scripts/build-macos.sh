#!/bin/bash
# One Apple Silicon builder, two target-specific CLI trees. No signing secrets here.
set -euo pipefail
test "$(uname -m)" = arm64
test "$(node -p process.arch)" = arm64
work="${1:?Pass the staging directory}"
version="$(node -p process.version)"
name="node-$version-darwin-x64"
url="https://nodejs.org/dist/$version"
mkdir -p "$work/node-x64" "$work/output"
(
  cd "$work/node-x64"
  curl --fail --silent --show-error --retry 3 "$url/SHASUMS256.txt" -o SHASUMS256.txt
  curl --fail --silent --show-error --retry 3 "$url/$name.tar.gz" -o "$name.tar.gz"
  awk -v name="$name.tar.gz" '$2 == name { print }' SHASUMS256.txt | shasum -a 256 -c -
  tar -xzf "$name.tar.gz" "$name/bin/node" "$name/LICENSE"
)
for arch in x64 arm64; do
  if [[ $arch == arm64 ]]; then
    mach=arm64
    target=aarch64-apple-darwin
    runtime="$(node -p process.execPath)"
  else
    mach=x86_64
    target=x86_64-apple-darwin
    runtime="$work/node-x64/$name/bin/node"
  fi
  FLOWX_NODE_BINARY="$runtime" pnpm tauri build --target "$target" --bundles app --config "$work/release.json"
  test "$(dist/cli/bin/node -p 'process.arch + " " + process.version')" = "$arch $version"
  test "$(dist/cli/flowx --version)" = "flowx $(node -p 'require("./package.json").version')"
  COPYFILE_DISABLE=1 tar -czf "$work/output/flowx-cli-darwin-$arch.tar.gz" -C dist cli
  mkdir "$work/$arch"
  ditto "src-tauri/target/$target/release/bundle/macos/Flowx.app" "$work/$arch/Flowx.app"
  test "$(lipo -archs "$work/$arch/Flowx.app/Contents/MacOS/flowx")" = "$mach"
done
