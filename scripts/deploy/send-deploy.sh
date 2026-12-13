#!/usr/bin/env bash
# Manda o documento de deploy do ambiente e espera o fim. O log do repositório é público:
# mostra só a situação. O detalhe fica no SSM, na conta da AWS.
# Uso: send-deploy.sh <homolog|production> <sha completo> <digest da API> <digest da migrate>
set -euo pipefail
environment="${1:-}" version="${2:-}" api_digest="${3:-}" migrate_digest="${4:-}"
[[ "$environment" =~ ^(homolog|production)$ ]] || { echo "ambiente inválido" >&2; exit 2; }
[[ "$version" =~ ^[0-9a-f]{40}$ ]] || { echo "versão inválida: precisa ser o sha completo" >&2; exit 2; }
for digest in "$api_digest" "$migrate_digest"; do
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "digest inválido: precisa ser sha256: e 64 caracteres" >&2; exit 2; }
done
export AWS_REGION="${AWS_REGION:-sa-east-1}"
interval="${POLL_SECONDS:-10}"
errors="$(mktemp)"
trap 'rm -f "$errors"' EXIT

# A mensagem de erro da AWS traz conta e ARN: só o código dela aparece.
error_code() { grep -oE '\(([A-Za-z]+)\)' "$errors" | head -1 || true; }

command_id="$(aws ssm send-command --document-name "kore-$environment-deploy" \
  --targets "Key=tag:kore-environment,Values=$environment" --parameters "version=$version,apiDigest=$api_digest,migrateDigest=$migrate_digest" \
  --timeout-seconds 120 --query Command.CommandId --output text 2>"$errors")" || {
  echo "a AWS recusou o comando $(error_code)" >&2
  exit 1
}
echo "deploy de $version em $environment: enviado"

last="" empty=0 failures=0
# O documento tem limite de 30 minutos; aqui, 35.
deadline=$((SECONDS + ${DEADLINE_SECONDS:-2100}))
while ((SECONDS < deadline)); do
  sleep "$interval"
  if ! statuses="$(aws ssm list-command-invocations --command-id "$command_id" \
    --query 'CommandInvocations[].Status' --output text 2>"$errors")"; then
    failures=$((failures + 1))
    ((failures < 6)) && continue
    echo "não consegui acompanhar o deploy $(error_code): confira no SSM" >&2
    exit 1
  fi
  failures=0
  read -ra list <<<"$statuses"
  if ((${#list[@]} == 0)) || [[ "${list[0]}" == None ]]; then
    empty=$((empty + 1))
    ((empty < 12)) && continue
    echo "nenhuma máquina de $environment recebeu o comando: está ligada e no SSM?" >&2
    exit 1
  fi
  ((${#list[@]} == 1)) || { echo "mais de uma máquina em $environment: confira no SSM" >&2; exit 1; }
  status="${list[0]}"
  [[ "$status" == "$last" ]] || echo "situação: $status"
  last="$status"
  case "$status" in
    Success) echo "deploy concluído"; exit 0 ;;
    Pending | InProgress | Delayed | Cancelling) ;;
    *) echo "o deploy falhou ($status): veja o detalhe no SSM, na conta de $environment" >&2; exit 1 ;;
  esac
done
echo "o deploy não terminou no prazo: confira no SSM antes de repetir" >&2
exit 1
