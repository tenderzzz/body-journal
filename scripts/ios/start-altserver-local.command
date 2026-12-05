#!/bin/zsh
# Start the installed AltServer-Local copy even when both editions share a bundle ID.
set -eu
local_app="$HOME/Applications/AltServer-Local.app"
local_exe="$local_app/Contents/MacOS/AltServer"
if [[ ! -x "$local_exe" ]]; then
  print -u2 "找不到 $local_app。请先恢复之前可用的 AltServer-Local。"
  exit 1
fi
/usr/bin/osascript -l JavaScript - "$local_app" <<'JXA'
ObjC.import('AppKit')
function run(args) {
  const target = args[0]
  const bundleID = 'com.rileytestut.AltServer'
  const list = () => {
    const running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(bundleID)
    const apps = []
    for (let i = 0; i < running.count; i++) apps.push(running.objectAtIndex(i))
    return apps
  }
  const path = app => ObjC.unwrap(app.bundleURL.path)
  const official = list().filter(app => path(app) === '/Applications/AltServer.app')
  const other = list().filter(app => path(app) !== target && path(app) !== '/Applications/AltServer.app')
  if (other.length) throw Error('请先退出其他位置的 AltServer：' + other.map(path).join('、'))
  for (const app of official) if (!app.terminate) throw Error('请从菜单栏退出官网版 AltServer，再打开此入口。')
  for (let i = 0; i < 30 && list().some(app => path(app) === '/Applications/AltServer.app'); i++) delay(0.2)
  if (list().some(app => path(app) === '/Applications/AltServer.app')) throw Error('官网版仍在运行，请从菜单栏退出后重试。')
  if (!list().some(app => path(app) === target)) {
    if (!$.NSWorkspace.sharedWorkspace.openURL($.NSURL.fileURLWithPath(target))) throw Error('macOS 未能打开 AltServer-Local。')
  }
  for (let i = 0; i < 30; i++) {
    if (list().some(app => path(app) === target)) return 'AltServer-Local 已在运行。'
    delay(0.2)
  }
  throw Error('AltServer-Local 未完成启动，请在访达中打开它并查看系统提示。')
}
JXA
