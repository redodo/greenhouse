#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
podman build -t adoption-agent:proto -f Containerfile .
echo "built adoption-agent:proto"
