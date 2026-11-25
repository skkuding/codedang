#!/usr/bin/env bash
# TAS-3060: run tc-cache-bench against AWS S3 inside the local kind PoC cluster.
# Run on the HOST (WSL/macOS with Docker Desktop, kind, kubectl), not the devcontainer.
#
#   infra/k8s/iris/poc/local-pv/run-s3-bench.sh [suite.json] [repeats]
#
# Credentials: uses $AWS_ACCESS_KEY_ID/$AWS_SECRET_ACCESS_KEY, else the host
# `tc-pv-poc` AWS CLI profile, else prompts (input hidden). Never written to disk;
# they only go into the in-cluster Secret iris-tc-bench-s3.
# Creates the kind cluster/namespace/PV if missing; never deletes anything.
set -euo pipefail

CLUSTER=iris-pv-poc
CTX=kind-$CLUSTER
NODE=$CLUSTER-control-plane
NS=iris
BUCKET=${BUCKET:-tc-pv-poc-dlwnsgk-seoul-20261124}
IMAGE=codedang-tc-cache-bench:tas3060
POD=iris-tc-cache-bench-s3

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../../../.." && pwd)
SUITE=${1:-$HERE/suite.s3.json}
REPEATS=${2:-5}
K="kubectl --context $CTX -n $NS"

for c in docker kind kubectl; do
  command -v "$c" >/dev/null || { echo "missing: $c" >&2; exit 1; }
done
[ -f "$SUITE" ] || { echo "suite not found: $SUITE" >&2; exit 1; }

if [ -z "${AWS_ACCESS_KEY_ID:-}" ] && command -v aws >/dev/null &&
  aws configure get aws_access_key_id --profile tc-pv-poc >/dev/null 2>&1; then
  AWS_ACCESS_KEY_ID=$(aws configure get aws_access_key_id --profile tc-pv-poc)
  AWS_SECRET_ACCESS_KEY=$(aws configure get aws_secret_access_key --profile tc-pv-poc)
fi
if [ -z "${AWS_ACCESS_KEY_ID:-}" ]; then
  read -rp 'AWS Access Key ID (tc-pv-poc): ' AWS_ACCESS_KEY_ID
  read -rsp 'AWS Secret Access Key: ' AWS_SECRET_ACCESS_KEY; echo
fi

echo '==> [1/6] kind cluster'
if ! kind get clusters | grep -qx "$CLUSTER"; then
  kind create cluster --name "$CLUSTER"
fi
docker exec "$NODE" mkdir -p /var/lib/iris/testcases
kubectl --context "$CTX" get ns "$NS" >/dev/null 2>&1 || kubectl --context "$CTX" create ns "$NS"

echo '==> [2/6] local PV/PVC'
kubectl --context "$CTX" apply -f "$HERE/storage.yaml"

echo '==> [3/6] build + load image (includes working-tree changes)'
docker build -f "$ROOT/apps/iris/example/tools/tc-cache-bench/Dockerfile" -t "$IMAGE" "$ROOT/apps/iris"
kind load docker-image "$IMAGE" --name "$CLUSTER"

echo '==> [4/6] secret + suite configmap'
$K create secret generic iris-tc-bench-s3 \
  --from-literal=AWS_ACCESS_KEY_ID="$AWS_ACCESS_KEY_ID" \
  --from-literal=AWS_SECRET_ACCESS_KEY="$AWS_SECRET_ACCESS_KEY" \
  --dry-run=client -o yaml | $K apply -f -
$K create configmap iris-tc-bench-suite --from-file=suite.json="$SUITE" \
  --dry-run=client -o yaml | $K apply -f -

echo '==> [5/6] benchmark pod'
# Recreate so a new image / secret is picked up.
$K delete pod "$POD" --ignore-not-found --wait=true
$K apply -f "$HERE/benchmark-pod-s3.yaml"
$K wait --for=condition=Ready "pod/$POD" --timeout=180s

echo "==> [6/6] measure (bucket=$BUCKET repeats=$REPEATS)"
mkdir -p "$HERE/results"
OUT="$HERE/results/s3-kind-$(date +%Y%m%dT%H%M%S).json"
$K exec "$POD" -- tc-cache-bench measure -suite /fixtures/suite.json \
  -bucket "$BUCKET" -cache-root /cache/testcases -repeats "$REPEATS" >"$OUT"
echo "report: $OUT"

if command -v jq >/dev/null; then
  jq -r '.results[] | [.dataset.name, .dataset.bundleBytes, .cold.medianMs, .warm.medianMs] | @tsv' "$OUT" |
    awk 'BEGIN{printf "%-18s %12s %10s %10s\n","dataset","bundleBytes","coldMed","warmMed"}
         {printf "%-18s %12d %10.1f %10.1f\n",$1,$2,$3,$4}'
fi
