#!/bin/sh
# Explicit operator entry point. Never modifies the host proxy or DNS.
set -eu
cd "$(dirname "$0")"
docker compose version >/dev/null
if [ ! -f .env ]; then
  if [ "$#" -ne 1 ]; then echo '首次启动请提供网站地址，例如 ./install.sh https://notify.example.org'; exit 1; fi
  ./prepare.sh "$1"
elif [ "$#" -gt 0 ]; then
  echo '已存在 .env，请核对 PUBLIC_ORIGIN 后运行 ./install.sh，不再传入地址。'
  exit 1
fi
docker compose config -q
docker compose up --build --wait --wait-timeout 120 -d
docker compose ps
echo '请使用 .env 中的 WEB_PASSWORD 登录网站，检查反向代理与 /healthz。'
