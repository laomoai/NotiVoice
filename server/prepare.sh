#!/bin/sh
# First-run setup, writes a new file only. Does not deploy or print secrets.
set -eu
cd "$(dirname "$0")"
umask 077
set -C
if [ -e .env ]; then echo '已有 .env，保留现有设置。'; exit 0; fi
origin="${1:-http://127.0.0.1:3418}"
case "$origin" in
  http://127.0.0.1:3418) ;;
  https://*) printf '%s\n' "$origin" | grep -Eq '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$' && [ "$(printf '%s' "$origin" | wc -l)" -eq 0 ] || { echo '请输入 HTTPS 域名，不带路径。'; exit 1; } ;;
  *) echo '自托管需要 HTTPS 地址。';exit 1;;
esac
command -v openssl >/dev/null
password="$(openssl rand -hex 24)"
token="$(openssl rand -hex 32)"
storage="$(openssl rand -hex 32)"
printf 'PUBLIC_ORIGIN=%s\nWEB_PASSWORD=%s\nAPI_TOKEN=%s\nMODEL_STORAGE_KEY=%s\n' "$origin" "$password" "$token" "$storage" >.env
echo '已生成 server/.env。请保管好此文件，登录密码见 WEB_PASSWORD。'
