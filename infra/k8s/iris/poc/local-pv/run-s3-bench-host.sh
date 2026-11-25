#!/usr/bin/env bash
# TAS-3060: run tc-cache-bench directly on the WSL host (no kind Pod, no CPU limit)
# against AWS S3 Seoul, to match the Local-Silo experiment's execution environment.
#
#   infra/k8s/iris/poc/local-pv/run-s3-bench-host.sh [rounds] [repeats]
#
# Needs bin/tc-cache-bench (static linux/amd64 build). No Go/Docker required.
# Credentials: $AWS_ACCESS_KEY_ID/$AWS_SECRET_ACCESS_KEY, else host `tc-pv-poc`
# AWS CLI profile, else hidden prompt. Never written to disk.
# Cache goes to $CACHE_ROOT (default ~/tc-bench-cache, WSL ext4; avoid /mnt/c).
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
BIN=$HERE/bin/tc-cache-bench
SUITE=$HERE/suite.s3.json
BUCKET=${BUCKET:-tc-pv-poc-dlwnsgk-seoul-20261124}
CACHE_ROOT=${CACHE_ROOT:-$HOME/tc-bench-cache}
ROUNDS=${1:-1}
REPEATS=${2:-5}

[ -x "$BIN" ] || { echo "missing binary: $BIN" >&2; exit 1; }
[ -f "$SUITE" ] || { echo "missing suite: $SUITE" >&2; exit 1; }

if [ -z "${AWS_ACCESS_KEY_ID:-}" ] && command -v aws >/dev/null &&
  aws configure get aws_access_key_id --profile tc-pv-poc >/dev/null 2>&1; then
  AWS_ACCESS_KEY_ID=$(aws configure get aws_access_key_id --profile tc-pv-poc)
  AWS_SECRET_ACCESS_KEY=$(aws configure get aws_secret_access_key --profile tc-pv-poc)
fi
if [ -z "${AWS_ACCESS_KEY_ID:-}" ]; then
  read -rp 'AWS Access Key ID (tc-pv-poc): ' AWS_ACCESS_KEY_ID
  read -rsp 'AWS Secret Access Key: ' AWS_SECRET_ACCESS_KEY; echo
fi
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_EC2_METADATA_DISABLED=true
unset MINIO_ENDPOINT_URL AWS_PROFILE AWS_DEFAULT_PROFILE

mkdir -p "$CACHE_ROOT" "$HERE/results"
echo "cache fs: $(df -T "$CACHE_ROOT" | awk 'NR==2{print $2}')  cpus: $(nproc)"

for r in $(seq 1 "$ROUNDS"); do
  OUT="$HERE/results/s3-host-$(date +%Y%m%dT%H%M%S).json"
  echo "==> round $r/$ROUNDS -> $OUT"
  "$BIN" measure -suite "$SUITE" -bucket "$BUCKET" -cache-root "$CACHE_ROOT" -repeats "$REPEATS" >"$OUT"
done
echo 'done. Results in results/s3-host-*.json'
