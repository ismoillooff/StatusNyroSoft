#!/usr/bin/env bash
# Deploy status.nyrosoft.uz from this repository. Idempotent; run as root:
#   bash /root/Project/StatusNyroSoft/deploy/deploy.sh            deploy
#   bash /root/Project/StatusNyroSoft/deploy/deploy.sh rollback   web: back to the previous release
# 1. tests and projects.json      4. nginx site (+ certificate choice), nginx -t, reload
# 2. web/ -> /var/www/nyrosoft/status/releases/<UTC id>, current -> it (keeps 5)
# 3. CLI + systemd unit, restart the monitor; if it does not come up, the web release is rolled back
# 5. health: the page, status.json fresh, and `nyrosoft-status deploy-check server`
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
WWW=/var/www/nyrosoft/status
SITE=status.nyrosoft.uz
NGINX_CONF=/etc/nginx/sites-available/$SITE.conf
LE_DIR=/etc/letsencrypt/live/$SITE
SELF_DIR=/etc/ssl/nyrosoft
ID="$(date -u +%Y%m%dT%H%M%SZ)"
say() { printf '\n== %s\n' "$*"; }
switch_to() { ln -sfn "releases/$1" "$WWW/current.new" && mv -T "$WWW/current.new" "$WWW/current"; echo "current -> releases/$1"; }
previous_release() { ls -1dt "$WWW"/releases/*/ 2>/dev/null | xargs -n1 basename | grep -vx "$(basename "$(readlink "$WWW/current")")" | head -1; }

if [[ "${1:-}" == "rollback" ]]; then
  prev="$(previous_release)"
  [[ -n "$prev" ]] || { echo "no previous release in $WWW/releases"; exit 1; }
  switch_to "$prev"
  exit 0
fi

say "tests"
python3 -m unittest discover -s "$REPO/monitor" -p 'test_*.py' 2>&1 | tail -1
node --test "$REPO/web/tests/model.test.js" 2>&1 | grep -E '^# (pass|fail)'
python3 "$REPO/monitor/monitor.py" registry validate

say "web -> $WWW/releases/$ID"
install -d -m 0755 "$WWW/releases"
DEST="$WWW/releases/$ID"
mkdir "$DEST"
( cd "$REPO/web" && tar --exclude=./tests --exclude='*.md' -cf - . ) | tar -xf - -C "$DEST"
grep -rl '?v=dev' "$DEST" --include='*.html' --include='*.css' | xargs -r sed -i "s/?v=dev/?v=$ID/g"
chmod -R a+rX "$DEST"
PREVIOUS="$(readlink "$WWW/current" 2>/dev/null | xargs -r basename || true)"
switch_to "$ID"
ls -1dt "$WWW"/releases/*/ | tail -n +6 | xargs -r rm -rf

say "CLI and monitor"
install -m 0755 "$REPO/deploy/bin/nyrosoft-status" /usr/local/bin/nyrosoft-status
install -m 0644 "$REPO/deploy/systemd/nyrosoft-status.service" /etc/systemd/system/nyrosoft-status.service
systemctl daemon-reload
systemctl enable nyrosoft-status.service >/dev/null
systemctl restart nyrosoft-status.service
sleep 5
if ! systemctl is-active --quiet nyrosoft-status.service; then
  echo "! nyrosoft-status did not start:"; journalctl -u nyrosoft-status -n 20 --no-pager
  [[ -n "$PREVIOUS" ]] && switch_to "$PREVIOUS"
  exit 1
fi
echo active

say "nginx"
if [[ -s "$LE_DIR/fullchain.pem" ]]; then
  CERT="$LE_DIR/fullchain.pem"; KEY="$LE_DIR/privkey.pem"
else  # first deploy: a temporary self-signed certificate until certbot has issued the real one
  install -d -m 0700 "$SELF_DIR"
  if [[ ! -s "$SELF_DIR/$SITE.pem" ]]; then
    openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=$SITE" \
      -keyout "$SELF_DIR/$SITE.key" -out "$SELF_DIR/$SITE.pem" 2>/dev/null
  fi
  CERT="$SELF_DIR/$SITE.pem"; KEY="$SELF_DIR/$SITE.key"
  echo "! no Let's Encrypt certificate yet, using $CERT (see README: SSL)"
fi
install -m 0644 "$REPO/deploy/nginx/nyrosoft-status-headers.conf" /etc/nginx/snippets/nyrosoft-status-headers.conf
BACKUP="$(mktemp)"; [[ -f "$NGINX_CONF" ]] && cp "$NGINX_CONF" "$BACKUP" || : > "$BACKUP"
sed -e "s#__CERT__#$CERT#" -e "s#__KEY__#$KEY#" "$REPO/deploy/nginx/$SITE.conf" > "$NGINX_CONF"
ln -sfn "$NGINX_CONF" "/etc/nginx/sites-enabled/$SITE.conf"
if ! nginx -t 2>/dev/null; then
  echo "! nginx -t failed, restoring the previous $NGINX_CONF"
  if [[ -s "$BACKUP" ]]; then cp "$BACKUP" "$NGINX_CONF"; else rm -f "$NGINX_CONF" "/etc/nginx/sites-enabled/$SITE.conf"; fi
  nginx -t; exit 1
fi
rm -f "$BACKUP"
systemctl reload nginx
sleep 2  # old workers finish; the first request after a reload can still hit them

say "check"
for path in / /status.json /badge.svg; do
  curl -sk -o /dev/null -w "%{http_code}  https://$SITE$path (local nginx)\n" --resolve "$SITE:443:127.0.0.1" "https://$SITE$path" || echo "000  $path"
done
/usr/local/bin/nyrosoft-status discover || true
say "monitoring (deploy-check)"
/usr/local/bin/nyrosoft-status deploy-check server --wait 150 || echo "! see above: the page is deployed, some server component is not up"
