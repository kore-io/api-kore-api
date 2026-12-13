#!/usr/bin/env bash
# Deploy e rollback da produção, só pelo PO (decisões 510 e 525). Pede o código do MFA. O sha
# está no resumo do CI da branch production, no GitHub; os digests, o comando busca na corrida
# dele. Precisa de git, gh (com login), curl, unzip, Docker e AWS CLI.
# Instalar a cópia, uma vez:  scripts/deploy/deploy-production.sh --install
# Uso, pela cópia:  ~/.local/share/kore-api/deploy <sha completo>
set -euo pipefail
usage() { sed -n '2,7p' "$0" >&2; exit 2; }
fail() { echo "$1" >&2; exit 1; }

repository=kore-io/api-kore-api
home="${KORE_PUBLISH_HOME:-$HOME/.local/share/kore-api}"
# Os arquivos da cópia, com o caminho que têm no repositório.
tool=(scripts/deploy/deploy-production.sh scripts/deploy/validate-version.sh scripts/deploy/send-deploy.sh)

# Um clone próprio: não lê a configuração nem os hooks do repositório de trabalho.
code() { git --no-pager --git-dir="$home/repo.git" "$@"; }
# O nome inteiro do ref: uma tag chamada production não pode entrar no lugar da branch.
production=refs/heads/production
update_code() { code fetch --quiet --no-tags origin "+$production:$production"; }
# Mensagem de commit e diff vêm de fora: sem caractere de controle, que esconderia linhas.
plain() { LC_ALL=C tr -d '\000-\010\013-\037\177'; }
copy_tool() {
  local path
  for path in "${tool[@]}"; do
    mkdir -p "$home/tool/$(dirname "$path")"
    code show "$production:$path" > "$home/tool/$path.new"
    chmod 755 "$home/tool/$path.new"
    # Arquivo novo no lugar do antigo: o bash ainda está lendo este.
    mv "$home/tool/$path.new" "$home/tool/$path"
  done
  ln -sfn "tool/${tool[0]}" "$home/deploy"
}

if [[ "${1:-}" == --install ]]; then
  mkdir -p "$home"
  [[ -d "$home/repo.git" ]] || git clone --quiet --bare "${KORE_PUBLISH_ORIGIN:-https://github.com/$repository.git}" "$home/repo.git"
  update_code
  copy_tool
  echo "cópia da production instalada: $home/deploy"
  exit 0
fi

[[ $# -eq 1 ]] || usage
version="$1"
[[ "$version" =~ ^[0-9a-f]{40}$ ]] || usage
[[ "$(readlink -f "$0")" == "$(readlink -f "$home/tool/${tool[0]}")" ]] ||
  fail "rode a cópia instalada, $home/deploy (para instalar: $0 --install)"
here="$home/tool/scripts/deploy"

update_code
changes="$(for path in "${tool[@]}"; do
  code show "$production:$path" 2>/dev/null | diff -u --label "cópia: $path" --label "production: $path" "$home/tool/$path" - || true
done)"
if [[ -n "$changes" ]]; then
  echo "O comando da production é diferente da sua cópia:"
  plain <<<"$changes"
  read -rp "Digite atualizar para trocar a cópia, ou Enter para seguir com a sua: " answer
  if [[ "$answer" == atualizar ]]; then
    copy_tool
    echo "cópia atualizada: rode o comando de novo"
    exit 0
  fi
fi

# Precisa ter sido a ponta da production: um commit do meio de um PR, com o CI alterado, e uma
# tag chamada production fariam um resumo falso.
tips="$(gh api --paginate "repos/$repository/activity?ref=$production&per_page=100" --jq '.[].after')"
grep -qxF "$version" <<<"$tips" || fail "o commit $version nunca foi a ponta da production"

# Os digests só valem se vierem da corrida verde do CI deste commit (decisão 525(4)). O pacote
# mais novo: pode haver mais de uma corrida, e o "Re-run all jobs" deixa dois na mesma.
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
runs="$(gh api "repos/$repository/actions/workflows/ci.yml/runs?head_sha=$version&branch=production&event=push&status=success" \
  --jq '.workflow_runs[].id')"
[[ -n "$runs" ]] || fail "o CI da production não está verde para $version"
artifact='' zip_digest=''
for run in $runs; do
  found="$(gh api "repos/$repository/actions/runs/$run/artifacts?name=image-digests" \
    --jq '[.artifacts[] | select(.expired | not)] | sort_by(.created_at) | last // empty | "\(.id) \(.digest)"')"
  [[ -n "$found" ]] || continue
  read -r artifact zip_digest <<<"$found"
  break
done
[[ -n "$artifact" ]] || fail "o CI de $version não guardou os digests: as imagens de produção estão desligadas, ou já passaram os 90 dias"
gh api "repos/$repository/actions/artifacts/$artifact/zip" > "$work/digests.zip"
echo "${zip_digest#sha256:}  $work/digests.zip" | sha256sum --check --status || fail "o arquivo dos digests não confere"
read -r built api_digest migrate_digest <<<"$(unzip -p "$work/digests.zip" images.txt)"
[[ "$built" == "$version" ]] || fail "os digests guardados não são de $version"
# Confere que as imagens existem no registro e são deste commit. Precisa de Docker.
GIT_DIR="$home/repo.git" "$here/validate-version.sh" "$version" "$api_digest" "$migrate_digest" "$production"

# Tudo o que entra e o que sai em relação ao que está no ar (decisão 525(1)). O cabeçalho vem
# do Caddy (tool-kore-infra) e aparece também no 503.
show_changes() {
  local from="$1" removed sensitive
  if [[ -z "$from" ]] || ! code cat-file -e "$from^{commit}" 2>/dev/null; then
    echo "    *** ATENÇÃO: não sei que versão está no ar. Não dá para listar o que muda. ***"
    return
  fi
  [[ "$from" != "$version" ]] || { echo "    É a versão que já está no ar."; return; }
  code log --format='    + %h %cs %an: %s' "$from..$version" | plain
  removed="$(code log --format='    - %h %cs %an: %s' "$version..$from" | plain)"
  if [[ -n "$removed" ]]; then
    printf '    *** ATENÇÃO: VOLTA DE VERSÃO. O banco não volta. Saem do ar: ***\n%s\n' "$removed"
  fi
  sensitive="$(code diff --name-only --line-prefix='      ' "$from" "$version" -- scripts/deploy .github ':(glob)deploy/*.env' | plain)"
  if [[ -n "$sensitive" ]]; then
    printf '    *** ATENÇÃO: muda como se publica: ***\n%s\n' "$sensitive"
  fi
}
now="$(curl -sS --max-time 10 -o /dev/null -D - https://api.kore.com.br/health 2>/dev/null |
  tr -d '\r' | sed -n 's/^x-kore-version: \([0-9a-f]\{40\}\)$/\1/Ip' || true)"
echo "PRODUÇÃO vai para $(code log -1 --format='%h de %cs, %s' "$version" | plain)"
echo "  https://api.kore.com.br: ${now:-versão desconhecida} -> $version"
show_changes "$now"
echo "  API:     $api_digest"
echo "  migrate: $migrate_digest"
read -rp "Digite production para continuar: " answer
[[ "$answer" == production ]] || fail "nada foi feito"
# O perfil está no README do tool-kore-infra. A credencial vale uma hora, só neste script.
credentials="$(aws configure export-credentials --profile "${KORE_DEPLOY_PROFILE:-kore-deploy}" --format env)"
eval "$credentials"
"$here/send-deploy.sh" production "$version" "$api_digest" "$migrate_digest"
