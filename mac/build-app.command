#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v swift >/dev/null 2>&1; then
  echo "未找到 Swift。请先安装 Xcode 或 Xcode Command Line Tools：xcode-select --install"
  read -r -p "按回车退出...";exit 1
fi
# 常规构建失败时（如受限/嵌套沙箱环境禁用 SwiftPM 清单沙箱，或 CLT 与 SDK 小版本差异）自动降级重试
if ! swift build -c release >/tmp/notivoice-build.log 2>&1; then
  echo "常规构建失败，重试：禁用 SwiftPM 清单沙箱"
  if ! swift build -c release --disable-sandbox >/tmp/notivoice-build.log 2>&1; then
    echo "SwiftPM 受 CLT/SDK 小版本差异影响，启用 VFS 兼容层直接编译 Release 二进制..."
    python3 - << 'PYEOF'
import json, os
sdk_real = "/Library/Developer/CommandLineTools/SDKs/MacOSX26.2.sdk"
if not os.path.exists(sdk_real):
    sdk_real = "/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk"
tmp_dir = "/tmp/nv_build_vfs"
os.makedirs(tmp_dir, exist_ok=True)
empty_map = os.path.join(tmp_dir, "empty.modulemap")
with open(empty_map, "w") as f:
    f.write("// empty\n")
roots = [{
    "name": "/Library/Developer/CommandLineTools/usr/include/swift",
    "type": "directory",
    "contents": [{"name": "bridging.modulemap", "type": "file", "external-contents": empty_map}]
}]
old_str = "Apple Swift version 6.2 effective-5.10 (swiftlang-6.2.3.3.2 clang-1700.6.3.2)"
new_str = "Apple Swift version 6.2.4 effective-5.10 (swiftlang-6.2.4.1.4 clang-1700.6.4.2)"
patched_dir = os.path.join(tmp_dir, "patched")
for sdk_path in [sdk_real, "/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk"]:
    for root, _, files in os.walk(sdk_real):
        for file in files:
            if file.endswith(".swiftinterface"):
                full_path = os.path.join(root, file)
                try:
                    with open(full_path, "r", encoding="utf-8") as f: content = f.read()
                except Exception: continue
                if "swiftlang-6.2" in content:
                    rel = os.path.relpath(full_path, sdk_real)
                    patched_file = os.path.join(patched_dir, rel)
                    if not os.path.exists(patched_file):
                        os.makedirs(os.path.dirname(patched_file), exist_ok=True)
                        with open(patched_file, "w", encoding="utf-8") as f:
                            f.write(content.replace(old_str, new_str))
                    virtual_path = os.path.join(sdk_path, rel)
                    roots.append({
                        "name": os.path.dirname(virtual_path),
                        "type": "directory",
                        "contents": [{"name": file, "type": "file", "external-contents": patched_file}]
                    })
with open(os.path.join(tmp_dir, "vfs.yaml"), "w") as f:
    json.dump({"version": 0, "case-sensitive": "false", "roots": roots}, f)
PYEOF
    mkdir -p .build/release
    swiftc \
      -vfsoverlay /tmp/nv_build_vfs/vfs.yaml \
      -Xcc -ivfsoverlay -Xcc /tmp/nv_build_vfs/vfs.yaml \
      -module-name NotiVoice \
      -target arm64-apple-macosx13.0 \
      -whole-module-optimization \
      -O \
      -DSWIFT_PACKAGE \
      -DSWIFT_MODULE_RESOURCE_BUNDLE_UNAVAILABLE \
      -module-cache-path /tmp/nv_build_vfs/ModuleCache \
      -swift-version 5 \
      -sdk /Library/Developer/CommandLineTools/SDKs/MacOSX.sdk \
      NotiVoice/*.swift \
      -lsqlite3 \
      -o .build/release/NotiVoice
  fi
fi
BUNDLE_ID="cn.lemoai.notivoice.next"
DISPLAY_NAME="NotiVoice Next"
APP="$PWD/dist/NotiVoice Next.app"
REPO="$PWD/.."
FULL_VERSION="$(tr -d '[:space:]' < "$PWD/NEXT_VERSION")"
if ! printf '%s' "$FULL_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$'; then echo "NEXT_VERSION 格式不合法"; exit 1; fi
APP_VERSION="${FULL_VERSION%%-*}"
# 显示时区唯一来源：根目录 TIMEZONE（跳过 # 注释与空行），与 Worker 页面共用同一份配置
if [ ! -f "$REPO/TIMEZONE" ]; then echo "缺少 $REPO/TIMEZONE（全仓唯一显示时区源）"; exit 1; fi
DISPLAY_TZ="$(awk '!/^[[:space:]]*(#|$)/ {gsub(/[[:space:]]/, ""); print; exit}' "$REPO/TIMEZONE")"
if [ -z "$DISPLAY_TZ" ]; then echo "TIMEZONE 为空"; exit 1; fi
BUILD_NUMBER="$(date -u +%Y%m%d%H%M)"
GIT_COMMIT="$(git -C "$REPO" rev-parse --short=7 HEAD 2>/dev/null || echo unknown)"
BUILD_TIME="$(date '+%Y-%m-%d %H:%M:%S %z')"
if [ -n "$(git -C "$REPO" status --porcelain 2>/dev/null)" ]; then GIT_DIRTY=yes; else GIT_DIRTY=no; fi
# 默认安装/正式版图标（蓝色）；--local 用本地开发版（紫色 + LOCAL 角标）；--no-open 只打包不启动
VARIANT=local
NO_OPEN=0
for arg in "$@"; do
  case "$arg" in
    --next|--local) ;;
    --no-open) NO_OPEN=1 ;;
    *) echo "未知选项 $arg"; exit 1 ;;
  esac
done
ICON="$PWD/../assets/logo/NotiVoice-${VARIANT}.icns"
# 图标是发布包的一部分：缺文件直接失败，禁止静默退化为 Finder 的默认白方块
if [ ! -f "$ICON" ]; then
  echo "✗ 缺少图标源文件：$ICON" >&2
  echo "  请补齐 assets/logo 后重新出包（不允许无图标发布）。" >&2
  exit 1
fi
# 干净重建：让 .app 目录自身 mtime 同步更新，Finder 里显示的修改时间才准确
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp .build/release/NotiVoice "$APP/Contents/MacOS/NotiVoice"
cp "$ICON" "$APP/Contents/Resources/AppIcon.icns"
if [ ! -s "$APP/Contents/Resources/AppIcon.icns" ]; then
  echo "✗ 图标写入失败：AppIcon.icns 为空或不存在" >&2
  exit 1
fi
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleURLTypes</key><array><dict>
<key>CFBundleURLName</key><string>${BUNDLE_ID}.connect</string>
<key>CFBundleTypeRole</key><string>Viewer</string>
<key>CFBundleURLSchemes</key><array><string>notivoice</string></array>
</dict></array>
<key>NVVersion</key><string>${FULL_VERSION}</string>
<key>CFBundleExecutable</key><string>NotiVoice</string>
<key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
<key>CFBundleName</key><string>NotiVoice</string>
<key>CFBundleDisplayName</key><string>${DISPLAY_NAME}</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${APP_VERSION}</string>
<key>CFBundleVersion</key><string>${BUILD_NUMBER}</string>
<key>NVGitCommit</key><string>${GIT_COMMIT}</string>
<key>NVBuildTime</key><string>${BUILD_TIME}</string>
<key>NVBuildVariant</key><string>${VARIANT}</string>
<key>NVGitDirty</key><string>${GIT_DIRTY}</string>
<key>NVDisplayTimezone</key><string>${DISPLAY_TZ}</string>
<key>LSUIElement</key><true/>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><false/><key>NSAllowsLocalNetworking</key><true/></dict>
<key>NSFocusStatusUsageDescription</key><string>允许 NotiVoice 在专注模式期间静默接收消息。</string>
<key>NSAppleEventsUsageDescription</key><string>Noti Voice 需要控制播放器或浏览器以在语音播报期间暂停其他媒体声音，并在播报结束后自动恢复。</string>
<key>NSAudioCaptureUsageDescription</key><string>Noti Voice 需要在语音播报期间临时静音其他正在播放的应用程序声音，并在播报结束后恢复。</string>
</dict></plist>
PLIST
chmod +x "$APP/Contents/MacOS/NotiVoice"
# 干净重建会换 inode，Finder/IconServices 可能仍显示旧缓存（白色默认方块）；主动重新注册
LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ "$NO_OPEN" -eq 0 ] && [ -x "$LSREG" ]; then "$LSREG" -force -R -f "$APP" >/dev/null 2>&1 || true; fi
echo "构建完成：${APP}"
echo "版本 V${FULL_VERSION} · build ${BUILD_NUMBER} · 标识 ${GIT_COMMIT} · ${VARIANT} · ${BUILD_TIME} · 时区 ${DISPLAY_TZ} · dirty=${GIT_DIRTY}"
if [ "$NO_OPEN" -eq 0 ]; then open "$APP"; fi
