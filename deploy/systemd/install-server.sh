#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root: sudo bash deploy/systemd/install-server.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! id -u mncode >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /var/lib/mncode --shell /usr/sbin/nologin mncode
fi

install -d -m 0750 -o mncode -g mncode /var/lib/mncode
install -d -m 0750 -o root -g mncode /etc/mncode
if [[ ! -f /etc/mncode/server.env ]]; then
  install -m 0640 -o root -g mncode /dev/null /etc/mncode/server.env
fi

install -m 0644 "${SCRIPT_DIR}/mncode-agents.slice" /etc/systemd/system/mncode-agents.slice
install -m 0644 "${SCRIPT_DIR}/mncode.service" /etc/systemd/system/mncode.service

systemctl daemon-reload
systemctl enable --now mncode-agents.slice
systemctl enable --now mncode.service
systemctl status --no-pager mncode.service
