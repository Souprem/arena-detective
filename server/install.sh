#!/usr/bin/env bash
# Installs or upgrades the Arena Detective archive server. Run from this folder: sudo ./install.sh
# Safe to re-run: it replaces the program and units, keeps the database and published files.
set -euo pipefail
cd "$(dirname "$0")"

if [[ $EUID -ne 0 ]]; then echo "run as root: sudo ./install.sh" >&2; exit 1; fi

NODE="${NODE:-$(command -v node || true)}"
if [[ -z "$NODE" && -n "${SUDO_USER:-}" ]]; then NODE="$(sudo -u "$SUDO_USER" -i bash -lc 'command -v node' 2>/dev/null || true)"; fi
if [[ -z "$NODE" ]]; then echo "node not found; install Node 22.13+ or run: sudo NODE=/path/to/node ./install.sh" >&2; exit 1; fi
NODE="$(readlink -f "$NODE")"
if ! "$NODE" -e "require('node:sqlite')" 2>/dev/null; then
  echo "$NODE ($("$NODE" -v)) has no built-in node:sqlite; Node 22.13 or newer is required" >&2; exit 1
fi
# A node under someone's home (nvm, fnm) must be readable by the service user.
if [[ "$NODE" == /home/* || "$NODE" == /root/* ]]; then
  mkdir -p /opt/arena-archive/node
  cp "$NODE" /opt/arena-archive/node/node
  NODE=/opt/arena-archive/node/node
  echo "copied node to $NODE (the service user can't read home directories)"
fi
echo "using $NODE ($("$NODE" -v))"

id arena-archive &>/dev/null || useradd --system --home-dir /var/lib/arena-archive --shell /usr/sbin/nologin arena-archive
install -d -o root -g root -m 755 /opt/arena-archive
install -d -o arena-archive -g arena-archive -m 755 /var/lib/arena-archive /var/lib/arena-archive/public
install -o root -g root -m 755 arena-archive.mjs /opt/arena-archive/arena-archive.mjs

for unit in arena-archive-sync.service arena-archive-sync.timer arena-archive-web.service; do
  sed "s#@NODE@#$NODE#g" "$unit" > "/etc/systemd/system/$unit"
done
systemctl daemon-reload
systemctl enable --now arena-archive-web.service arena-archive-sync.timer
systemctl restart arena-archive-web.service

if [[ ! -f /var/lib/arena-archive/public/manifest.json ]]; then
  echo "starting the first sync in the background (30-60 min; follow with: journalctl -fu arena-archive-sync)"
  systemctl start --no-block arena-archive-sync.service
fi

echo
echo "Installed. Next, publish it on your tailnet (once):"
echo "  sudo tailscale serve --bg 8787"
echo "Then in Arena Detective → Archive → Archive server, enter:"
echo "  https://$(hostname -s).<your-tailnet>.ts.net/   (shown by: tailscale serve status)"
