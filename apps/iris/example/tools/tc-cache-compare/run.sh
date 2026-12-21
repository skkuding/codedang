#!/usr/bin/env bash
# Compare the local PV PoC and the Silo PoC at the same time, on the same host.
#
#   cp .env.example .env      # fill in
#   ./run.sh build            # build both PoC images
#   ./run.sh generate         # write fixtures (~62 MiB) to $WORK_DIR
#   ./run.sh upload           # upload them to $ORIGIN_S3_BUCKET (needs aws CLI)
#   ./run.sh compare          # quick look: 5 simultaneous rounds per size
#   ./run.sh compare -repeats 20 -solo 5    # final measurement
#   ./run.sh down             # stop containers; add -v to delete the caches too
#
# Results go to $WORK_DIR/results (default ~/tc-cache-compare/results).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

[ -f .env ] || { echo 'missing .env; copy .env.example first' >&2; exit 1; }
set -a
# shellcheck disable=SC1091
. ./.env
WORK_DIR=${WORK_DIR:-$HOME/tc-cache-compare}
set +a
mkdir -p "$WORK_DIR/results"

command=${1:-help}
[ $# -eq 0 ] || shift
case "$command" in
  build)
    docker compose build
    ;;
  generate)
    docker compose run --rm --no-deps --user "$(id -u):$(id -g)" coordinator \
      generate -out /work/fixtures
    echo "fixtures: $WORK_DIR/fixtures"
    ;;
  upload)
    echo "uploading to s3://$ORIGIN_S3_BUCKET/testcases/cmp-v1-*"
    [ -n "${AWS_SESSION_TOKEN:-}" ] || unset AWS_SESSION_TOKEN
    aws s3 cp --recursive --region ap-northeast-2 \
      "$WORK_DIR/fixtures/objects" "s3://$ORIGIN_S3_BUCKET/"
    ;;
  compare)
    [ -f "$WORK_DIR/fixtures/suite.json" ] || { echo 'run generate and upload first' >&2; exit 1; }
    out=$WORK_DIR/results/$(date +%Y%m%dT%H%M%S)
    mkdir "$out"
    docker compose up -d pv-worker silo silo-worker
    # Silo's own CPU and memory are part of its cost, so record all containers.
    while sleep 1; do
      docker stats --no-stream --format \
        "$(date +%s),{{.Name}},{{.CPUPerc}},{{.MemUsage}}" \
        $(docker compose ps -q pv-worker silo silo-worker) || true
    done >"$out/stats.csv" 2>/dev/null &
    stats=$!
    trap 'kill "$stats" 2>/dev/null || true' EXIT
    docker compose run --rm -T --no-deps coordinator \
      compare -suite /work/fixtures/suite.json "$@" \
      >"$out/results.json" 2> >(tee "$out/summary.txt" >&2)
    echo "results: $out"
    ;;
  down)
    docker compose --profile tools down "$@"
    ;;
  *)
    sed -n '2,12p' run.sh
    exit 1
    ;;
esac
