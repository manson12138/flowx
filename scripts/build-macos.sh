#!/bin/bash
# One Apple Silicon builder, two target-specific CLI trees. No signing secrets here.
set -euo pipefail
test "$(uname -m)" = arm64
test "$(node -p process.arch)" = arm64
work="${RUNNER_TEMP:?}"
version="$(node -p process.version)"
name="node-$version-darwin-x64"
url="https://nodejs.org/dist/$version"
mkdir -p "$work/node-x64" dist/release
(
  cd "$work/node-x64"
  curl --fail --silent --show-error --retry 3 "$url/SHASUMS256.txt" -o SHASUMS256.txt
  curl --fail --silent --show-error --retry 3 "$url/$name.tar.gz" -o "$name.tar.gz"
  awk -v name="$name.tar.gz" '$2 == name { print }' SHASUMS256.txt | shasum -a 256 -c -
  tar -xzf "$name.tar.gz" "$name/bin/node" "$name/LICENSE"
)
node scripts/release.ts config > "$work/release.json"
for arch in arm64 x64; do
  if [[ $arch == arm64 ]]; then
    target=aarch64-apple-darwin
    runtime="$(node -p process.execPath)"
  else
    target=x86_64-apple-darwin
    runtime="$work/node-x64/$name/bin/node"
  fi
  FLOWX_NODE_BINARY="$runtime" pnpm tauri build --target "$target" --no-bundle --config "$work/release.json"
  test "$(dist/cli/bin/node -p 'process.arch + " " + process.version')" = "$arch $version"
  test "$(dist/cli/flowx --version)" = "flowx $(node -p 'require("./package.json").version')"
  COPYFILE_DISABLE=1 tar -czf "dist/release/flowx-cli-darwin-$arch.tar.gz" -C dist cli
  test ! -e "$work/cli-$arch"
  mv dist/cli "$work/cli-$arch"
done
