#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
podman build --target base -t greenhouse-agent:proto -f Containerfile .
echo "built greenhouse-agent:proto"
