#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVER_DIR="$REPO_DIR/server"
VENV_PYTHON="$SERVER_DIR/.venv/bin/python"
PLIST_PATH="$HOME/Library/LaunchAgents/com.zhihucurator.server.plist"
LOG_OUT="$HOME/Library/Logs/zhihu-curator-server.log"
LOG_ERR="$HOME/Library/Logs/zhihu-curator-server.err.log"

if [ ! -x "$VENV_PYTHON" ]; then
  PY_BIN="$(command -v /opt/homebrew/bin/python3.12 || command -v /opt/homebrew/bin/python3 || command -v python3)"
  echo "[install_launchd] 未找到虚拟环境，正在使用 $PY_BIN 创建 $SERVER_DIR/.venv ..."
  "$PY_BIN" -m venv "$SERVER_DIR/.venv"
  "$VENV_PYTHON" -m pip install -e "$SERVER_DIR"
fi

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.zhihucurator.server</string>
  <key>WorkingDirectory</key>
  <string>$SERVER_DIR</string>
  <key>ProgramArguments</key>
  <array>
    <string>$VENV_PYTHON</string>
    <string>-m</string>
    <string>uvicorn</string>
    <string>app.main:app</string>
    <string>--host</string>
    <string>0.0.0.0</string>
    <string>--port</string>
    <string>8765</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$LOG_OUT</string>
  <key>StandardErrorPath</key>
  <string>$LOG_ERR</string>
</dict>
</plist>
EOF

launchctl unload "$PLIST_PATH" 2>/dev/null || true
launchctl load -w "$PLIST_PATH"

echo "[install_launchd] 已安装并启动 com.zhihucurator.server"
echo "  日志：$LOG_OUT"
echo "  配置与 Bearer Token：$HOME/.zhihu-curator/config.json"
echo "  健康检查：curl http://127.0.0.1:8765/v1/health"
