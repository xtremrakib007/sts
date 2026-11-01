#!/data/data/com.termux/files/usr/bin/env bash
# Keeps the sender running: restarts it if it stops. Run: bash start.sh
cd "$(dirname "$0")"
command -v termux-wake-lock >/dev/null && termux-wake-lock
while true; do
  node index.js
  echo "Sender stopped ($?). Restarting in 10 s… (Ctrl+C twice to quit)"
  sleep 10
done
