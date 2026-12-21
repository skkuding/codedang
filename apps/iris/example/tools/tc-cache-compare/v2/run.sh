#!/usr/bin/env bash
# Second comparison: both loaders in Go, both caching the manifest. No Docker.
#
#   ./run.sh build       # build both workers into $WORK_DIR/v2/bin
#   ./run.sh generate    # write fixtures to $WORK_DIR; upload with ../run.sh upload
#   ./run.sh compare -repeats 20 -solo 5
#
# Needs Linux, Go, curl, and the silo binary from the image in ../compose.yaml:
#   docker create --name silo-bin <image> && docker cp silo-bin:/usr/bin/silo . && docker rm silo-bin
# Settings: SILO_BIN, ORIGIN_S3_BUCKET and AWS credentials, from ../.env or the environment.
#
# Only this build swaps in _overlay/cache.go, the manifest-caching PV loader from
# branch t3060-local-pv-poc. The source tree and the first comparison are unchanged.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
here=$PWD
iris=$(cd ../../../.. && pwd)

if [ -f ../.env ]; then
  set -a
  # shellcheck disable=SC1091
  . ../.env
  set +a
fi
[ -n "${AWS_SESSION_TOKEN:-}" ] || unset AWS_SESSION_TOKEN
work=${WORK_DIR:-$HOME/tc-cache-compare}
bin=$work/v2/bin
port=${PORT_BASE:-19300}

command=${1:-help}
[ $# -eq 0 ] || shift
case "$command" in
  build)
    mkdir -p "$bin"
    printf '{"Replace":{"%s":"%s"}}' \
      "$iris/src/service/testcase/cache.go" "$here/_overlay/cache.go" >"$bin/overlay.json"
    cd "$iris"
    go build -overlay "$bin/overlay.json" -o "$bin/tc-cache-compare" ./example/tools/tc-cache-compare
    go build -o "$bin/silo-worker" ./example/tools/tc-cache-compare/v2/silo-worker
    ;;
  generate)
    "$bin/tc-cache-compare" generate -out "$work/fixtures"
    ;;
  compare)
    : "${SILO_BIN:?Set SILO_BIN to the silo binary}" "${ORIGIN_S3_BUCKET:?Set ORIGIN_S3_BUCKET}"
    suite=${SUITE:-$work/fixtures/suite.json}
    [ -f "$suite" ] || { echo "missing $suite; run generate and upload first" >&2; exit 1; }
    out=$work/v2/$(date +%Y%m%dT%H%M%S)
    mkdir -p "$out"/{silo,pv,tmp}
    export AWS_EC2_METADATA_DISABLED=true MINIO_UPDATE=off MINIO_BROWSER=off
    export SILO_ROOT_USER=tc-compare SILO_ROOT_PASSWORD=tc-compare-local-only
    pids=()
    trap 'kill "${pids[@]}" 2>/dev/null || true; wait' EXIT

    # Same CPU limits as the first comparison: 1 per worker, 2 for the Silo server.
    MINIO_ROOT_USER=$SILO_ROOT_USER MINIO_ROOT_PASSWORD=$SILO_ROOT_PASSWORD \
      taskset -c "${SILO_CPUS:-4,6}" "$SILO_BIN" server "$out/silo" --address "127.0.0.1:$port" >"$out/silo.log" 2>&1 &
    pids+=($!)
    curl -fsS --retry 20 --retry-connrefused --retry-delay 1 -o /dev/null "http://127.0.0.1:$port/minio/health/live"
    taskset -c "${PV_CPU:-0}" "$bin/tc-cache-compare" pv-worker -cached-manifest \
      -addr "127.0.0.1:$((port + 1))" -cache-root "$out/pv" >"$out/pv-worker.log" 2>&1 &
    pids+=($!)
    TMPDIR=$out/tmp CACHE_S3_ENDPOINT=http://127.0.0.1:$port ADDR=127.0.0.1:$((port + 2)) \
      taskset -c "${SILO_WORKER_CPU:-2}" "$bin/silo-worker" >"$out/silo-worker.log" 2>&1 &
    pids+=($!)

    "$bin/tc-cache-compare" compare -cached-manifest -suite "$suite" \
      -pv "http://127.0.0.1:$((port + 1))" -silo "http://127.0.0.1:$((port + 2))" "$@" \
      >"$out/results.json" 2> >(tee "$out/summary.txt" >&2)
    names=(silo-server pv-worker silo-worker)
    for i in 0 1 2; do
      echo "${names[$i]}: $(ps -o time= -p "${pids[$i]}") CPU, $(awk '/VmHWM/{printf "%.0f MiB peak", $2/1024}' "/proc/${pids[$i]}/status")"
    done | tee "$out/usage.txt"
    echo "results: $out"
    ;;
  *)
    sed -n '2,14p' run.sh
    exit 1
    ;;
esac
