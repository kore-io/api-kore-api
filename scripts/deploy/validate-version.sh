#!/usr/bin/env bash
# A versão precisa ser um commit da branch, e os dois digests, das imagens desse commit.
# Uso: validate-version.sh <sha completo> <digest da API> <digest da migrate> [branch]
set -euo pipefail
version="${1:-}"
[[ "$version" =~ ^[0-9a-f]{40}$ ]] || { echo "versão inválida: precisa ser o sha completo, com 40 caracteres" >&2; exit 2; }
git merge-base --is-ancestor "$version" "${4:-HEAD}" 2>/dev/null || { echo "o commit $version não está na branch" >&2; exit 1; }
registry="${KORE_REGISTRY:-ghcr.io/kore-io}"
check() {
  local image="$registry/$1@$2" revision
  [[ "$2" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "digest inválido: precisa ser sha256: e 64 caracteres" >&2; exit 2; }
  docker pull --quiet "$image" >/dev/null 2>&1 || { echo "$1: não há imagem com esse digest" >&2; exit 1; }
  # Pega a troca de digests entre versões, ou entre as duas imagens.
  revision="$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")"
  [[ "$revision" == "$version" ]] || { echo "$1: esse digest não é do commit $version" >&2; exit 1; }
}
check api-kore-api "${2:-}"
check api-kore-api-migrate "${3:-}"
echo "versão $version conferida"
