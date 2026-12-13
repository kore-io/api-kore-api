#!/usr/bin/env bash
# Deploy e rollback da produção, só pelo PO (decisão 510). Pede o código do MFA. O sha e
# os digests estão no resumo do CI da branch production, no GitHub.
# Uso: scripts/deploy/deploy-production.sh <sha completo> <digest da API> <digest da migrate>
set -euo pipefail
[[ $# -eq 3 ]] || { sed -n '2,4p' "$0" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"
# Pega o digest trocado ou de outra versão antes de pedir o MFA. Precisa de Docker.
git -C "$here" fetch --quiet origin production
(cd "$here" && ./validate-version.sh "$@" origin/production)
echo "PRODUÇÃO vai para o commit $1"
echo "  API:     $2"
echo "  migrate: $3"
read -rp "Digite production para continuar: " answer
[[ "$answer" == production ]] || { echo "nada foi feito" >&2; exit 1; }
# O perfil está no README do tool-kore-infra. A credencial vale uma hora, só neste script.
credentials="$(aws configure export-credentials --profile "${KORE_DEPLOY_PROFILE:-kore-deploy}" --format env)"
eval "$credentials"
exec "$here/send-deploy.sh" production "$@"
