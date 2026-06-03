#!/usr/bin/env bash
# Open the Scrabble server port (default 8000) in firewalld for LAN devices.
set -euo pipefail

PORT="${SCRABBLE_PORT:-8000}"

if ! command -v firewall-cmd >/dev/null 2>&1; then
  echo "firewall-cmd not found. Install firewalld or open TCP port ${PORT} manually."
  exit 1
fi

if [[ "${EUID}" -ne 0 ]]; then
  echo "Root required. Re-run with:"
  echo "  sudo SCRABBLE_PORT=${PORT} $0"
  exit 1
fi

firewall-cmd --permanent --add-port="${PORT}/tcp"
firewall-cmd --reload

if firewall-cmd --query-port="${PORT}/tcp" >/dev/null; then
  echo "Firewall: TCP ${PORT} is open (permanent)."
  firewall-cmd --list-ports
else
  echo "Failed to verify port ${PORT}."
  exit 1
fi