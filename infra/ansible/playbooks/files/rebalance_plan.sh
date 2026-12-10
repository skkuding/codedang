#!/usr/bin/env bash
# 노드별 Pod 수를 보고, Pod가 몰린 노드에 있는 Deployment 중 다시 배치해도 되는 것을 고른다. 클러스터를 바꾸지 않는다.
# control-plane 노드에서 root로 실행한다. (tasks/rebalance.yml)
#
#   rebalance_plan.sh --server https://<이 노드 IP>:6443 [--kubeconfig PATH] [--tolerance 0.2] [--min-excess 5]
#                     [--exclude-namespaces kube-system,longhorn-system]
#
# 노드 Pod 수: Running Pod 중 DaemonSet·static Pod를 뺀 수 (어느 노드에나 같은 수로 있으므로)
# 몰린 노드: Pod 수가 평균 x (1 + tolerance)보다 많고, 평균보다 min-excess개 이상 많은 schedulable·Ready 노드
# 다시 배치할 Deployment: 몰린 노드에 Pod가 있고 아래 조건을 모두 만족하는 것
#   - RollingUpdate (Recreate는 재시작 중 멈춤)
#   - PVC를 쓰지 않음 (RWO 볼륨이나 local PV는 옮길 수 없음)
#   - nodeSelector/필수 nodeAffinity로 특정 노드에 묶여 있지 않음
#   - 지금 모든 복제본이 Ready (고장 난 것을 건드리지 않음)
set -euo pipefail

server="" kubeconfig=/etc/kubernetes/admin.conf tolerance=0.2 min_excess=5 exclude=""
while [ $# -gt 0 ]; do
  case "$1" in
    --server) server="${2:-}"; shift 2 ;;
    --kubeconfig) kubeconfig="${2:-}"; shift 2 ;;
    --tolerance) tolerance="${2:-}"; shift 2 ;;
    --min-excess) min_excess="${2:-}"; shift 2 ;;
    --exclude-namespaces) exclude="${2:-}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
: "${server:?--server is required}"

k() { kubectl --kubeconfig "$kubeconfig" --server "$server" --request-timeout=30s "$@"; }

# Pod 목록은 인자로 넘기기에 너무 크므로(ARG_MAX) 임시 파일로 넘긴다.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
k get nodes -o json >"$tmp/nodes.json"
k get pods -A -o json >"$tmp/pods.json"
k get deployments -A -o json >"$tmp/deploys.json"

jq -n -c -M \
  --slurpfile nodes_in "$tmp/nodes.json" --slurpfile pods_in "$tmp/pods.json" --slurpfile deploys_in "$tmp/deploys.json" \
  --argjson tolerance "$tolerance" --argjson min_excess "$min_excess" \
  --arg exclude "$exclude" '
  $nodes_in[0] as $nodes | $pods_in[0] as $pods | $deploys_in[0] as $deploys
  | ($exclude | split(",") | map(select(length > 0))) as $excluded
  | [$nodes.items[]
      | select((.spec.unschedulable // false) | not)
      | select([.status.conditions[]? | select(.type == "Ready" and .status == "True")] | length > 0)
      | .metadata.name] as $schedulable
  | [$pods.items[]
      | select(.status.phase == "Running" and .spec.nodeName != null)
      | select((.metadata.ownerReferences[0].kind // "") as $k | $k != "DaemonSet" and $k != "Node")] as $movable_pods
  | ($schedulable | map({key: ., value: 0}) | from_entries) as $zero
  | ($zero + ($movable_pods | map(select(.spec.nodeName as $n | $schedulable | index($n)))
              | group_by(.spec.nodeName) | map({key: .[0].spec.nodeName, value: length}) | from_entries)) as $counts
  | (if ($schedulable | length) > 0 then ([$counts[]] | add) / ($schedulable | length) else 0 end) as $avg
  | [$counts | to_entries[] | select(.value > $avg * (1 + $tolerance) and .value - $avg >= $min_excess) | .key] as $overloaded
  # Deployment별로 몰린 노드에 있는 Pod 수
  | [$movable_pods[]
      | select(.metadata.ownerReferences[0].kind == "ReplicaSet")
      | select(.spec.nodeName as $n | $overloaded | index($n))
      | (.metadata.labels["pod-template-hash"] // "") as $hash
      | {ns: .metadata.namespace,
         name: (.metadata.ownerReferences[0].name
                | if $hash != "" then sub("-" + $hash + "$"; "") else . end)}]
    | group_by("\(.ns)/\(.name)") | map({key: "\(.[0].ns)/\(.[0].name)", value: length}) | from_entries as $on_overloaded
  | [$deploys.items[]
      | "\(.metadata.namespace)/\(.metadata.name)" as $id
      | select($on_overloaded[$id] != null)
      | .spec.template.spec as $ps
      | {id: $id, pods_on_overloaded: $on_overloaded[$id],
         reason: (
           if ($excluded | index($id | split("/")[0])) then "excluded namespace"
           elif (.spec.strategy.type // "RollingUpdate") == "Recreate" then "Recreate strategy"
           elif ([$ps.volumes[]? | select(.persistentVolumeClaim)] | length > 0) then "uses a PVC"
           elif ($ps.nodeSelector // {} | has("kubernetes.io/hostname")) then "pinned by nodeSelector"
           elif ([$ps.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[]?
                   .matchExpressions[]? | select(.key == "kubernetes.io/hostname")] | length > 0) then "pinned by nodeAffinity"
           elif (.spec.replicas // 1) == 0 then "scaled to zero"
           elif (.status.readyReplicas // 0) < (.spec.replicas // 1) then "not fully ready"
           else null end)}] as $candidates
  # 몰린 노드들이 평균보다 많은 만큼만 옮긴다. 몰린 노드의 Pod가 많은 Deployment부터 고른다.
  | ([$overloaded[] | $counts[.] - $avg] | add // 0 | floor) as $excess
  | (reduce ([$candidates[] | select(.reason == null)] | sort_by(-.pods_on_overloaded, .id))[] as $c
       ({picked: [], moved: 0};
        if .moved < $excess then {picked: (.picked + [$c.id]), moved: (.moved + $c.pods_on_overloaded)} else . end)) as $sel
  | {
      node_pods: $counts,
      average: (($avg * 10 | round) / 10),
      overloaded: $overloaded,
      excess: $excess,
      moved_estimate: $sel.moved,
      restart: $sel.picked,
      skipped: [$candidates[] | select(.reason != null) | {id, reason}] | sort_by(.id)
    }'
