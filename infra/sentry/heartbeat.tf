# Each server sends a check-in every minute from the node-heartbeat DaemonSet
# (infra/k8s/node-heartbeat). In-cluster alerts stop when the whole cluster,
# or the server running Grafana, goes down; these monitors catch that because
# Sentry raises the alert when the check-ins stop.
#
# Check-ins for a slug with no monitor are dropped, so add a server here when
# it joins a cluster.
locals {
  heartbeat_nodes = {
    stage      = ["skkuding-1", "skkuding-2", "skkuding-3"]
    production = ["skkuding-4f-1", "skkuding-4f-2", "skkuding-4f-3", "skkuding-4f-5"]
  }

  heartbeat_monitors = merge([
    for env, nodes in local.heartbeat_nodes : {
      for node in nodes : node => { environment = env }
    }
  ]...)
}

resource "sentry_cron_monitor" "node" {
  for_each = local.heartbeat_monitors

  organization = data.sentry_organization.skkuding.slug
  project      = sentry_project.infra.slug
  # The DaemonSet builds this slug from the node name.
  slug        = "node-${each.key}"
  name        = "[${local.environment_labels[each.value.environment]}] 서버 ${each.key} 살아 있음"
  description = "서버 ${each.key} 가 1분마다 보내는 신호가 3번 연속 오지 않으면 장애로 봅니다. 서버가 꺼졌거나, 학교 인터넷이 끊겼거나, 신호를 보내는 파드(node-heartbeat)가 그 서버에서 돌지 않는 경우입니다."

  owner = {
    team_id = sentry_team.codedang.internal_id
  }

  schedule = {
    interval_value = 1
    interval_unit  = "minute"
  }
  checkin_margin_minutes  = 1
  failure_issue_threshold = 3
  recovery_threshold      = 1
  # Check-ins report ok directly without an in-progress step, so this never
  # applies.
  max_runtime_minutes = 1
}
