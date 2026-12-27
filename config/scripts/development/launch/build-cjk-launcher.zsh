#!/bin/zsh
set -eu
umask 077
cd -- "${0:A:h}/../../../.."
target=${1:-"$HOME/Desktop/cjk.app"}
source_root=${2:-"$PWD"}
if [[ "$OSTYPE" != darwin* || "$target" != *.app || -e "$target" || -L "$target" ]]; then
  print -u2 '请在 macOS 上指定一个尚不存在的 .app 路径。'
  exit 1
fi

stage=$(mktemp -d "${target:h}/.cjk.XXXXXXXX")
trap 'rm -r -- "$stage"' EXIT
bundle="$stage/cjk.app"
contents="$bundle/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
cp resources/build/cjk.icns "$contents/Resources/cjk.icns"
clang -fobjc-arc -Os -framework AppKit config/scripts/development/launch/cjk-launcher.m -o "$contents/MacOS/cjk"

plist="$contents/Info.plist"
plutil -create xml1 "$plist"
for field in CFBundleExecutable CFBundleDisplayName CFBundleName; do
  plutil -insert "$field" -string cjk "$plist"
done
plutil -insert CFBundleIdentifier -string local.orca-cjk.desktop-launcher "$plist"
plutil -insert CFBundleIconFile -string cjk.icns "$plist"
plutil -insert CFBundlePackageType -string APPL "$plist"
plutil -insert CFBundleVersion -string 2 "$plist"
plutil -insert LSUIElement -bool YES "$plist"
plutil -insert NSHighResolutionCapable -bool YES "$plist"
plutil -insert CjkSourceRoot -string "${source_root:A}" "$plist"
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
mv "$bundle" "$target"
