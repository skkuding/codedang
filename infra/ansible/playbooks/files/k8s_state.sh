#!/usr/bin/env bash
# Kubernetes 클러스터 상태를 JSON 한 줄로 출력한다. 클러스터를 바꾸지 않는다.
# control-plane 노드에서 root로 실행한다. (admin kubeconfig, kubectl, jq 필요)
# discover_cluster.yml과 tasks/cluster_check.yml이 ansible.builtin.script로 실행한다.
#
#   k8s_state.sh --server https://<이 노드 IP>:6443 --etcd-pod etcd-<이 노드 이름> [옵션]
#
# --mode state       상태만 출력 (기본)
# --mode check       상태와 함께 문제 목록(problems)을 출력하고, 문제가 있으면 exit 3
# --target NODE      정비할 노드. control-plane이면 이 노드가 빠져도 etcd quorum이 유지되는지 본다.
#                    이 노드에 codedang.dev/maintenance-cordoned가 있으면(이전 실행이 정비하다 멈춘 노드)
#                    이 노드 자신이 NotReady이거나 이 노드의 etcd 멤버가 죽어 있는 것은 문제로 보지 않는다. (이어서 진행하기 위해)
# --baseline-b64 B   시작 시점의 비정상 Pod 수({"<ns>/<kind>/<owner>": 개수}, base64 JSON).
#                    이보다 비정상 Pod가 늘어난 소유자만 문제로 본다.
# --endpoint NAME    controlPlaneEndpoint 이름. 이 노드에서 가리키는 IP를 endpoint_ip로 출력한다.
# --deprecated       --server로 지정한 API 서버의 apiserver_requested_deprecated_apis 메트릭과 그 서버의 시작 시각도 출력한다.
#                    메트릭은 그 API 서버 한 대가 시작한 뒤의 호출만 센다.
# --kubeconfig PATH  기본 /etc/kubernetes/admin.conf
#
# admin.conf의 server는 controlPlaneEndpoint(/etc/hosts에서 첫 control-plane)라서
# 그 노드가 꺼져 있으면 접속할 수 없다. 그래서 항상 --server로 이 노드의 API 서버를 직접 쓴다.
set -euo pipefail

mode=state server="" etcd_pod="" target="" baseline_b64="" endpoint="" deprecated=false
kubeconfig=/etc/kubernetes/admin.conf
while [ $# -gt 0 ]; do
  case "$1" in
    --mode) mode="${2:-}"; shift 2 ;;
    --server) server="${2:-}"; shift 2 ;;
    --etcd-pod) etcd_pod="${2:-}"; shift 2 ;;
    --target) target="${2:-}"; shift 2 ;;
    --baseline-b64) baseline_b64="${2:-}"; shift 2 ;;
    --endpoint) endpoint="${2:-}"; shift 2 ;;
    --kubeconfig) kubeconfig="${2:-}"; shift 2 ;;
    --deprecated) deprecated=true; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
: "${server:?--server is required}" "${etcd_pod:?--etcd-pod is required}"
case "$mode" in state | check) ;; *) echo "--mode must be state or check" >&2; exit 2 ;; esac
command -v jq >/dev/null || { echo "jq is not installed on $(hostname)" >&2; exit 2; }

k() { kubectl --kubeconfig "$kubeconfig" --server "$server" --request-timeout=30s "$@"; }
etcd() {
  k -n kube-system exec "$etcd_pod" -- etcdctl --endpoints=https://127.0.0.1:2379 \
    --cacert=/etc/kubernetes/pki/etcd/ca.crt \
    --cert=/etc/kubernetes/pki/etcd/server.crt \
    --key=/etc/kubernetes/pki/etcd/server.key \
    --command-timeout=15s "$@"
}

nodes=$(k get nodes -o json | jq -c '[.items[] | {
  name: .metadata.name,
  control_plane: (.metadata.labels | has("node-role.kubernetes.io/control-plane")),
  ready: ([.status.conditions[]? | select(.type == "Ready" and .status == "True")] | length > 0),
  unschedulable: (.spec.unschedulable // false),
  maintenance_cordoned: ((.metadata.annotations // {}) | has("codedang.dev/maintenance-cordoned")),
  rebalance_cordoned: ((.metadata.annotations // {}) | has("codedang.dev/rebalance-cordoned")),
  ip: ([.status.addresses[]? | select(.type == "InternalIP") | .address][0] // ""),
  kubelet: .status.nodeInfo.kubeletVersion
}]')

cluster_config=$(k -n kube-system get configmap kubeadm-config -o jsonpath='{.data.ClusterConfiguration}')
cluster_version=$(awk '$1 == "kubernetesVersion:" {gsub(/["\047]/, "", $2); print $2; exit}' <<<"$cluster_config")
cluster_name=$(awk '$1 == "clusterName:" {gsub(/["\047]/, "", $2); print $2; exit}' <<<"$cluster_config")

# etcd: 실패해도 빈 값으로 두고 아래 검사에서 문제로 잡는다.
etcd_members=$(etcd member list -w json 2>/dev/null | jq -c '[.members[]? | {name, learner: (.isLearner // false)}]' || true)
[ -n "$etcd_members" ] || etcd_members='[]'
# endpoint health는 하나라도 비정상이면 exit 1이지만 JSON은 그대로 출력한다.
etcd_health=$(etcd endpoint health --cluster -w json 2>/dev/null || true)
etcd_health=$(jq -c '[.[]? | {endpoint, health: (.health == true)}]' <<<"${etcd_health:-[]}" 2>/dev/null || echo '[]')
if alarms_raw=$(etcd alarm list 2>/dev/null); then
  etcd_alarms=$(jq -R -s -c 'split("\n") | map(select(length > 0))' <<<"$alarms_raw")
else
  etcd_alarms='["etcd alarm list failed"]'
fi

# Longhorn이 설치된 클러스터만: attached 상태인데 healthy가 아닌 볼륨 (detached 볼륨은 unknown이 정상)
# CRD 목록을 못 읽으면 "Longhorn 없음"으로 넘기지 않고 실패한다.
crds=$(k get crd -o name)
if grep -qx 'customresourcedefinition.apiextensions.k8s.io/volumes.longhorn.io' <<<"$crds"; then
  longhorn_unhealthy=$(k -n longhorn-system get volumes.longhorn.io -o json | jq -c '[.items[]
    | select(.status.state == "attached" and .status.robustness != "healthy")
    | {name: .metadata.name, robustness: .status.robustness}]')
else
  longhorn_unhealthy=null
fi

# 비정상 Pod: Pending/Unknown이거나, Running인데 Ready가 아님.
# Pod 이름은 재생성되면 바뀌므로 소유자(ReplicaSet/StatefulSet 등) 기준으로 개수를 센다.
pods_json=$(k get pods -A -o json)
unhealthy_pods=$(jq -c '[.items[]
  | select(.status.phase == "Pending" or .status.phase == "Unknown"
      or (.status.phase == "Running"
          and ([.status.conditions[]? | select(.type == "Ready" and .status == "True")] | length == 0)))
  | "\(.metadata.namespace)/\(.metadata.ownerReferences[0].kind // "Pod")/\(.metadata.ownerReferences[0].name // .metadata.name)"]
  | group_by(.) | map({key: .[0], value: length}) | from_entries' <<<"$pods_json")

# 실행 중인 Pod가 모두 한 노드에 있는 Deployment/StatefulSet: 그 노드를 drain하면 잠시 멈춘다. (복제본 1개 등)
single_node_workloads=$(jq -c '[.items[]
  | select(.status.phase == "Running" and .spec.nodeName != null)
  | (.metadata.ownerReferences[0] // {}) as $o
  | select($o.kind == "ReplicaSet" or $o.kind == "StatefulSet")
  | {node: .spec.nodeName,
     workload: (if $o.kind == "ReplicaSet"
                then "\(.metadata.namespace)/Deployment/\($o.name | sub("-[a-z0-9]+$"; ""))"
                else "\(.metadata.namespace)/StatefulSet/\($o.name)" end)}]
  | group_by(.workload) | map(select(map(.node) | unique | length == 1) | {node: .[0].node, workload: .[0].workload})
  | group_by(.node) | map({key: .[0].node, value: map(.workload)}) | from_entries' <<<"$pods_json")

# 특정 노드 하나에 묶인 PV(local-path 등): 그 노드가 꺼지면 사용하는 Pod는 다른 노드에서 뜰 수 없다.
local_pvs=$(k get pv -o json | jq -c '[.items[]
  | select(.status.phase == "Bound")
  | {claim: "\(.spec.claimRef.namespace)/\(.spec.claimRef.name)",
     node: ([.spec.nodeAffinity.required.nodeSelectorTerms[]?.matchExpressions[]?
             | select(.key == "kubernetes.io/hostname" and .operator == "In" and (.values | length) == 1)
             | .values[0]][0])}
  | select(.node != null)]
  | group_by(.node) | map({key: .[0].node, value: map(.claim)}) | from_entries')

endpoint_ip=""
if [ -n "$endpoint" ]; then
  endpoint_ip=$(getent ahostsv4 "$endpoint" | awk '{print $1; exit}' || true)
fi

deprecated_apis='[]'
apiserver_started=null
if [ "$deprecated" = true ]; then
  metrics=$(k get --raw /metrics)
  apiserver_started=$({ grep '^process_start_time_seconds ' <<<"$metrics" || true; } | awk '{printf "%.0f", $2; exit}')
  [ -n "$apiserver_started" ] || apiserver_started=null
  deprecated_apis=$({ grep '^apiserver_requested_deprecated_apis{' <<<"$metrics" || true; } | jq -R -s -c '
    def lbl($n): (capture("[{,]" + $n + "=\"(?<v>[^\"]*)\"") | .v) // "";
    split("\n") | map(select(length > 0) | {
      group: lbl("group"), version: lbl("version"), resource: lbl("resource"),
      removed_release: lbl("removed_release")
    }) | unique')
fi

baseline='{}'
if [ -n "$baseline_b64" ]; then
  baseline=$(printf '%s' "$baseline_b64" | base64 -d)
fi

out=$(jq -n -c \
  --arg mode "$mode" --arg target "$target" \
  --arg cluster_version "$cluster_version" --arg cluster_name "$cluster_name" --arg endpoint_ip "$endpoint_ip" \
  --argjson nodes "$nodes" \
  --argjson etcd_members "$etcd_members" --argjson etcd_health "$etcd_health" \
  --argjson etcd_alarms "$etcd_alarms" \
  --argjson longhorn_unhealthy "$longhorn_unhealthy" \
  --argjson unhealthy_pods "$unhealthy_pods" --argjson baseline "$baseline" \
  --argjson local_pvs "$local_pvs" --argjson deprecated_apis "$deprecated_apis" \
  --argjson single_node_workloads "$single_node_workloads" --argjson apiserver_started "$apiserver_started" '
  ($etcd_members | length) as $m
  | ([$etcd_health[] | select(.health)] | length) as $h
  | (($m / 2 | floor) + 1) as $quorum
  | ([$unhealthy_pods | to_entries[] | select(.value > ($baseline[.key] // 0))
      | "\(.key) (\($baseline[.key] // 0) -> \(.value))"]) as $new_pods
  | ([$nodes[] | select(.name == $target)][0] // {}) as $t
  | (($t.control_plane // false) and $target != "") as $target_cp
  # 이전 실행이 정비하다 멈춘 노드를 이어서 정비하는 중인지
  | ($t.maintenance_cordoned // false) as $resuming
  # 정비할 노드의 etcd 멤버가 지금 healthy인지 (endpoint 주소의 호스트를 노드 IP와 비교)
  # 노드 IP와 맞는 endpoint를 찾지 못하면(이름이나 다른 IP로 광고하는 경우) 살아 있다고 보고 보수적으로 계산한다.
  | [$etcd_health[] | select(.endpoint | sub("^[a-z]+://"; "") | split(":")[0] == ($t.ip // "-"))] as $target_eps
  | (($target_eps | length) == 0 or ([$target_eps[] | select(.health)] | length > 0)) as $target_etcd_up
  # 이어서 정비하는 노드는 자기 멤버 하나가 죽어 있는 것을 허용한다.
  | (if $resuming and $target_cp and ($target_etcd_up | not) then 1 else 0 end) as $allowed_down
  # 이 노드를 내리면 남는 healthy 멤버 수
  | ($h - (if $target_etcd_up then 1 else 0 end)) as $remaining
  | {
      cluster_version: $cluster_version,
      cluster_name: $cluster_name,
      endpoint_ip: $endpoint_ip,
      nodes: $nodes,
      etcd: {members: $m, healthy: $h, health: $etcd_health, alarms: $etcd_alarms,
             learners: [$etcd_members[] | select(.learner) | .name]},
      longhorn_unhealthy: $longhorn_unhealthy,
      unhealthy_pods: $unhealthy_pods,
      new_unhealthy_pods: $new_pods,
      local_pvs: $local_pvs,
      single_node_workloads: $single_node_workloads,
      deprecated_apis: $deprecated_apis,
      apiserver_started: $apiserver_started,
      resuming: $resuming,
      problems: (if $mode != "check" then [] else
        [ ($nodes[] | select(.ready | not) | select(($resuming and .name == $target) | not)
             | "node \(.name) is not Ready"),
          (if $m == 0 then "cannot read etcd members" else empty end),
          (if ($m - $h) > $allowed_down then "etcd healthy members \($h)/\($m)" else empty end),
          ($etcd_members[] | select(.learner) | "etcd member \(.name) is a learner"),
          ($etcd_alarms[] | "etcd alarm: \(.)"),
          (if $target_cp and $remaining < $quorum
             then "taking \($target) down would break etcd quorum (\($remaining) of \($m) left)" else empty end),
          (($longhorn_unhealthy // [])[] | "longhorn volume \(.name) is \(.robustness)"),
          ($new_pods[] | "more unhealthy pods than at start: \(.)")
        ] end)
    }')

printf '%s\n' "$out"
if [ "$(jq '.problems | length' <<<"$out")" -gt 0 ]; then
  exit 3
fi
