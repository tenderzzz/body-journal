#!/bin/zsh
# 身体手记 0.12.0 · 餐食分量和营养核查。双击验证更新并打开应用。
set -eu
PROJECT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
APP_DIR="$HOME/Applications"
APP_PATH="$APP_DIR/身体手记.app"
ZIP="$PROJECT_DIR/release/身体手记-mac-arm64.zip"
bundle_value() { /usr/libexec/PlistBuddy -c "Print $2" "$1/Contents/Info.plist"; }
SOURCE_VERSION="$(sed -n 's/^  "version": "\([0-9][0-9.]*\)",$/\1/p' "$PROJECT_DIR/package.json" | head -1)"
INSTALLED_VERSION="$(bundle_value "$APP_PATH" CFBundleShortVersionString 2>/dev/null || true)"
# 同版本复修也比较实际程序内容，避免跳过同号修复包。
different=0
new_hash=""
if [[ -f "$PROJECT_DIR/release/build.json" ]]; then
  metadata="$PROJECT_DIR/release/build.json"
  build_version="$(/usr/bin/plutil -extract version raw -o - "$metadata" 2>/dev/null || true)"
  new_hash="$(/usr/bin/plutil -extract asarHash raw -o - "$metadata" 2>/dev/null || true)"
  if [[ -z "$new_hash" || -z "$build_version" || "$build_version" != "$SOURCE_VERSION" ]]; then
    echo "iCloud 中的版本信息尚未同步完整。请稍后再试，原应用已保留。" >&2
    exit 1
  fi
  if [[ -f "$APP_PATH/Contents/Resources/app.asar" ]]; then
    old_hash="$(/usr/bin/shasum -a 256 "$APP_PATH/Contents/Resources/app.asar")"
    [[ "${old_hash%% *}" == "$new_hash" ]] || different=1
  fi
fi
if [[ ! -d "$APP_PATH" || "$different" == 1 || ( -n "$SOURCE_VERSION" && "$INSTALLED_VERSION" != "$SOURCE_VERSION" ) ]]; then
  if [[ ! -f "$ZIP" ]]; then
    echo "找不到安装包：$ZIP" >&2
    echo "请先运行 npm run package，或将已下载的安装包放在上述位置。" >&2
    exit 1
  fi
  CHECKSUMS="$PROJECT_DIR/release/SHA256SUMS.txt"
  if [[ -f "$CHECKSUMS" ]]; then
    expected="$(awk '$2=="release/身体手记-mac-arm64.zip" {print $1}' "$CHECKSUMS")"
    actual="$(/usr/bin/shasum -a 256 "$ZIP")"
    if [[ -z "$expected" || "${actual%% *}" != "$expected" ]]; then
      echo "安装包校验未通过。请等 iCloud 下载完同一版本的安装包和校验文件后重试，原应用已保留。" >&2
      exit 1
    fi
  fi
  echo "正在验证并安装身体手记 ${SOURCE_VERSION}，已有餐食记录将保留…"
  mkdir -p "$APP_DIR"
  stage_dir="$(mktemp -d "$APP_DIR/.bodyjournal-install.XXXXXX")"
  cleanup() {
    if [[ -d "$stage_dir/previous.app" && ! -e "$APP_PATH" ]]; then
      /bin/mv "$stage_dir/previous.app" "$APP_PATH" || return
    fi
    /bin/rm -rf "$stage_dir"
  }
  trap cleanup EXIT
  /usr/bin/ditto -x -k "$ZIP" "$stage_dir"
  candidate="$stage_dir/身体手记.app"
  [[ "$(bundle_value "$candidate" CFBundleIdentifier)" == "local.bodyjournal.personal" ]]
  [[ "$(bundle_value "$candidate" CFBundleShortVersionString)" == "$SOURCE_VERSION" ]]
  /usr/bin/codesign --verify --deep --strict "$candidate"
  if [[ -n "$new_hash" ]]; then
    extracted="$(/usr/bin/shasum -a 256 "$candidate/Contents/Resources/app.asar")"
    if [[ "${extracted%% *}" != "$new_hash" ]]; then
      echo "安装包内容与本次更新不一致。请等待 iCloud 同步完成，原应用已保留。" >&2
      exit 1
    fi
  fi
  if [[ -d "$APP_PATH" ]]; then
    /usr/bin/osascript - "$APP_PATH" <<'APPLESCRIPT'
on run argv
    set targetApp to (POSIX file (item 1 of argv)) as alias
    tell application (targetApp as text)
        if it is running then quit
    end tell
end run
APPLESCRIPT
    /bin/mv "$APP_PATH" "$stage_dir/previous.app"
  fi
  /bin/mv "$candidate" "$APP_PATH"
fi
# 仅记录本机安装来源，以便同步页核对同一 iCloud 目录下的更新说明。
profile="$HOME/Library/Application Support/BodyJournal"
/bin/mkdir -p "$profile"
printf '%s\n' "$PROJECT_DIR" > "$profile/installer-folder.txt"
/usr/bin/open "$APP_PATH"
