#!/bin/bash
# Build only the isolated application. Does not install, notarize or open it.
set -euo pipefail
cd "$(dirname "$0")/.."
version="$(cat mac/NEXT_VERSION)"
app="mac/dist/NotiVoice Next.app"
destination="mac/dist/NotiVoice-Next-$version-macOS-arm64.zip"
bash mac/build-app.command --next --no-open
plutil -lint "$app/Contents/Info.plist"
test "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" = cn.lemoai.notivoice.next
lipo "$app/Contents/MacOS/NotiVoice" -verify_arch arm64
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"
ditto -c -k --keepParent --norsrc "$app" "$destination"
unzip -tq "$destination"
shasum -a 256 "$destination"
