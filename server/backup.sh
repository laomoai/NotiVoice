#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
folder="${1:-./backups}"
mkdir -p "$folder"
name="notivoice-$(date -u +%Y%m%dT%H%M%SZ).sqlite"
test ! -e "$folder/$name"
docker compose exec -T notivoice node server/maintenance.mjs backup "/tmp/$name"
tmp="$(mktemp "$folder/.backup.XXXXXXXX")"
trap 'rm -f "$tmp"' EXIT
expected="$(docker compose exec -T notivoice sha256sum "/tmp/$name" | cut -d ' ' -f 1)"
docker compose exec -T notivoice cat "/tmp/$name" > "$tmp"
actual="$(openssl dgst -sha256 -r "$tmp" | cut -d ' ' -f 1)"
test -n "$expected"
test "$actual" = "$expected"
ln "$tmp" "$folder/$name"
docker compose exec -T notivoice node -e 'require("node:fs").unlinkSync(process.argv[1])' "/tmp/$name"
printf '备份已完成 %s\n' "$folder/$name"
