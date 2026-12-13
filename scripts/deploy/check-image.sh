#!/usr/bin/env bash
# Recusa a imagem que leva segredo, fonte ou arquivo fora do previsto. O pacote é público.
# Uso: check-image.sh <imagem> <runtime|migrate>
set -euo pipefail
image="$1"
case "$2" in
  runtime) expected="dist node_modules package.json" ;;
  migrate) expected="node_modules package.json pnpm-lock.yaml prisma prisma.config.ts" ;;
  *) echo "alvo desconhecido: $2" >&2; exit 2 ;;
esac
run() { docker run --rm --network none --entrypoint sh "$image" -c "$1"; }

found="$(run 'ls -A /app' | sort | tr '\n' ' ' | sed 's/ $//')"
[[ "$found" == "$expected" ]] || { echo "$2: /app tem '$found', esperado '$expected'" >&2; exit 1; }

# Fora das dependências, que vêm do lockfile.
leaks="$(run "find /app /root /home /tmp -path /app/node_modules -prune -o \( -name '.env*' -o -name '.npmrc' -o -name '.git' \
  -o -name '*.pem' -o -name '*.key' -o -name '*.map' -o -name '*.spec.*' \) -print 2>/dev/null" || true)"
[[ -z "$leaks" ]] || { echo "$2: não pode levar:" >&2; echo "$leaks" >&2; exit 1; }

user="$(docker image inspect --format '{{.Config.User}}' "$image")"
[[ "$user" == node ]] || { echo "$2: roda como '${user:-root}', esperado node" >&2; exit 1; }
env_leaks="$(docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$image" | grep -vE '^(PATH|NODE_VERSION|YARN_VERSION|NODE_ENV|PNPM_HOME)=|^$' | cut -d= -f1 || true)"
[[ -z "$env_leaks" ]] || { echo "$2: variável fora do previsto: $env_leaks" >&2; exit 1; }
echo "$2: conteúdo conferido"
