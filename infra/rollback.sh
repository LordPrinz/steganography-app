#!/usr/bin/env bash
# Rolls the production stack back to the images of an earlier release (docs/deployment.md, "Rolling back").
#
#   IMAGE_PREFIX=ghcr.io/<owner>/<repo> ./rollback.sh <image-tag>
#
# Run it on the VM in the directory that holds compose.prod.yml and .env (/opt/stego). The tag is the commit SHA of
# the release to return to; the registry login must already exist. Pulling comes first and `set -e` stops the script
# when the tag is missing, so a typo leaves the running stack untouched. Migrations are not undone: the older
# `migrate` image applies nothing, and the older code must work with the current schema (see the deployment notes).
set -euo pipefail

tag="${1:-}"
if [[ ! "$tag" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
  echo "usage: IMAGE_PREFIX=ghcr.io/<owner>/<repo> $0 <image-tag>" >&2
  echo "the tag may contain letters, digits, '_', '.' and '-' only (a commit SHA in practice)" >&2
  exit 64
fi
: "${IMAGE_PREFIX:?set IMAGE_PREFIX}"

cd "$(dirname "${BASH_SOURCE[0]}")"
export IMAGE_TAG="$tag"
compose=(docker compose --env-file .env -f compose.prod.yml)

echo "Rolling back to ${IMAGE_PREFIX}-*:${tag}"
"${compose[@]}" pull
if ! "${compose[@]}" up -d --remove-orphans --wait --wait-timeout 240; then
  echo "Rollback did not become healthy:" >&2
  "${compose[@]}" ps >&2
  "${compose[@]}" logs --tail 50 >&2
  exit 1
fi
"${compose[@]}" ps
