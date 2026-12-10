#!/usr/bin/env bash
# 노드별 Pod 수를 보고, Pod가 몰린 노드에 있는 Deployment 중 다시 배치해도 되는 것을 고른다. 클러스터를 바꾸지 않는다.
# control-plane 노드에서 root로 실행한다. (tasks/rebalance.yml)
#
#   rebalance_plan.sh --server https://<이 노드 IP>:6443 [--kubeconfig PATH] [--tolerance 0.2] [--min-excess 5]
#                     [--exclude-namespaces kube-system,longhorn-system]
#
# 노드 Pod 수: Running Pod 중 DaemonSet·static Pod를 뺀 수 (어느 노드에나 같은 수로 있으므로)
# 대상 노드: schedulable·Ready이고 NoSchedule/NoExecute taint가 없는 노드
# 몰린 노드: Pod 수가 평균 x (1 + tolerance)보다 많고, 평균보다 min-excess개 이상 많은 노드 중 **가장 많은 한 대**
#   (여러 대를 한꺼번에 막으면 재시작한 Pod가 남은 노드 하나에 몰리므로 한 번에 한 대만 다룬다)
# 다시 배치할 Deployment: 몰린 노드에 Pod가 있고 아래 조건을 모두 만족하는 것
#   - RollingUpdate이고, 재시작하는 동안 Ready 복제본이 하나 이상 남음 (maxUnavailable/maxSurge 계산)
#   - PVC, hostPath, hostPort를 쓰지 않음 (옮길 수 없거나 옮기면 안 되는 것)
#   - nodeSelector/필수 nodeAffinity로 특정 노드에 묶여 있지 않음
#   - 필수 podAntiAffinity나 DoNotSchedule topologySpreadConstraints가 없음
#     (몰린 노드를 막은 동안 새 Pod를 놓을 자리가 없어 rollout이 멈출 수 있음)
#   - 지금 모든 복제본이 Ready (고장 난 것을 건드리지 않음)
# 옮길 Pod 수는 몰린 노드가 평균에 더 가까워지는 경우에만 늘린다. (excess를 크게 넘기지 않음)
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
  # intOrString(정수 또는 "25%")를 복제본 수 기준 정수로 바꾼다. maxSurge는 올림, maxUnavailable은 내림 (Kubernetes 규칙)
  def resolve($v; $r; $up):
    if ($v | type) == "string" and ($v | endswith("%"))
    then (($v | rtrimstr("%") | tonumber) * $r / 100) | (if $up then ceil else floor end)
    else ($v | tonumber) end;
  $nodes_in[0] as $nodes | $pods_in[0] as $pods | $deploys_in[0] as $deploys
  | ($exclude | split(",") | map(select(length > 0))) as $excluded
  | [$nodes.items[]
      | select((.spec.unschedulable // false) | not)
      | select([.status.conditions[]? | select(.type == "Ready" and .status == "True")] | length > 0)
      | select([.spec.taints[]? | select(.effect == "NoSchedule" or .effect == "NoExecute")] | length == 0)
      | .metadata.name] as $schedulable
  | [$pods.items[]
      | select(.status.phase == "Running" and .spec.nodeName != null)
      | select((.metadata.ownerReferences[0].kind // "") as $k | $k != "DaemonSet" and $k != "Node")] as $movable_pods
  | ($schedulable | map({key: ., value: 0}) | from_entries) as $zero
  | ($zero + ($movable_pods | map(select(.spec.nodeName as $n | $schedulable | index($n)))
              | group_by(.spec.nodeName) | map({key: .[0].spec.nodeName, value: length}) | from_entries)) as $counts
  | (if ($schedulable | length) > 0 then ([$counts[]] | add) / ($schedulable | length) else 0 end) as $avg
  | ([$counts | to_entries[] | select(.value > $avg * (1 + $tolerance) and .value - $avg >= $min_excess)]
     | sort_by(-.value) | .[0:1] | map(.key)) as $overloaded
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
      | (.spec.replicas // 1) as $r
      | resolve(.spec.strategy.rollingUpdate.maxSurge // "25%"; $r; true) as $surge
      | resolve(.spec.strategy.rollingUpdate.maxUnavailable // "25%"; $r; false) as $unavail0
      # 둘 다 0이면 Kubernetes는 maxUnavailable을 1로 본다.
      | (if $surge == 0 and $unavail0 == 0 then 1 else $unavail0 end) as $unavail
      | {id: $id, pods_on_overloaded: $on_overloaded[$id],
         reason: (
           if ($excluded | index($id | split("/")[0])) then "excluded namespace"
           elif (.spec.strategy.type // "RollingUpdate") == "Recreate" then "Recreate strategy"
           elif $r == 0 then "scaled to zero"
           elif ($r - $unavail) < 1 then "restart would stop every replica (maxUnavailable \($unavail), maxSurge \($surge))"
           elif ([$ps.volumes[]? | select(.persistentVolumeClaim)] | length > 0) then "uses a PVC"
           elif ([$ps.volumes[]? | select(.hostPath)] | length > 0) then "uses a hostPath volume"
           elif ([($ps.containers + ($ps.initContainers // []))[]?.ports[]? | select((.hostPort // 0) > 0)] | length > 0) then "uses a hostPort"
           elif ($ps.nodeSelector // {} | has("kubernetes.io/hostname")) then "pinned by nodeSelector"
           elif ([$ps.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[]?
                   .matchExpressions[]? | select(.key == "kubernetes.io/hostname")] | length > 0) then "pinned by nodeAffinity"
           elif ($ps.affinity.podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution // [] | length > 0)
             then "required podAntiAffinity"
           elif ([$ps.topologySpreadConstraints[]? | select(.whenUnsatisfiable == "DoNotSchedule")] | length > 0)
             then "DoNotSchedule topology spread"
           elif (.status.readyReplicas // 0) < $r then "not fully ready"
           else null end)}] as $candidates
  # 몰린 노드가 평균보다 많은 만큼(excess)을 기준으로, 큰 것부터 보되 넣었을 때 평균과의 차이가
  # 지금보다 줄어드는 것만 고른다. (|excess - (moved + k)| < |excess - moved|, 즉 k < 2 x (excess - moved))
  | ([$overloaded[] | $counts[.] - $avg] | add // 0 | floor) as $excess
  | (reduce ([$candidates[] | select(.reason == null)] | sort_by(-.pods_on_overloaded, .id))[] as $c
       ({picked: [], moved: 0};
        if $c.pods_on_overloaded < 2 * ($excess - .moved)
        then {picked: (.picked + [$c.id]), moved: (.moved + $c.pods_on_overloaded)} else . end)) as $sel
  | {
      node_pods: $counts,
      average: (($avg * 10 | round) / 10),
      overloaded: $overloaded,
      excess: $excess,
      moved_estimate: $sel.moved,
      restart: $sel.picked,
      skipped: [$candidates[] | select(.reason != null) | {id, reason}] | sort_by(.id)
    }'
