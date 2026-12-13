#!/usr/bin/env bash
# Constrói as duas imagens do commit, confere o conteúdo e envia ao GHCR. O que vale é o
# digest desta build: a etiqueta <sha> é só para achar a imagem, porque outro workflow do
# repositório poderia regravá-la. Por isso, imagem já publicada não é reaproveitada.
# Uso: publish-images.sh <sha completo>   (GHCR_USER e GHCR_TOKEN no ambiente)
set -euo pipefail
version="${1:-}"
[[ "$version" =~ ^[0-9a-f]{40}$ ]] || { echo "versão inválida: precisa ser o sha completo" >&2; exit 2; }
[[ "$(git rev-parse HEAD)" == "$version" ]] || { echo "o código aqui não é o do commit $version" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"
registry="${KORE_REGISTRY:-ghcr.io/kore-io}"
api="$registry/api-kore-api:$version" migrate="$registry/api-kore-api-migrate:$version"

build() {
  docker build --quiet --target "$2" \
    --label "org.opencontainers.image.source=https://github.com/kore-io/api-kore-api" \
    --label "org.opencontainers.image.revision=$version" \
    -t "$1" . >/dev/null
  "$here/check-image.sh" "$1" "$2"
}
# Devolve o digest que o registro confirmou para este envio.
push() {
  local digest
  digest="$(docker push "$1" | sed -n 's/.*digest: \(sha256:[0-9a-f]\{64\}\) .*/\1/p' | tail -1)"
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "o registro não devolveu o digest de $1" >&2; return 1; }
  echo "$digest"
}

# Constrói e confere as duas antes de enviar a primeira.
build "$api" runtime
build "$migrate" migrate
printf '%s' "$GHCR_TOKEN" | docker login "${registry%%/*}" -u "$GHCR_USER" --password-stdin >/dev/null
api_digest="$(push "$api")"
migrate_digest="$(push "$migrate")"

{
  echo "api_digest=$api_digest"
  echo "migrate_digest=$migrate_digest"
} >> "${GITHUB_OUTPUT:-/dev/stdout}"
{
  echo "### Imagens de \`$version\`"
  echo
  echo "| Imagem | Digest |"
  echo "|---|---|"
  echo "| API | \`$api_digest\` |"
  echo "| migrate | \`$migrate_digest\` |"
} >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
