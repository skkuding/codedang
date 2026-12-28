# Checks from outside the cluster that each service answers through its public
# domain. In-cluster probing (Alloy) cannot catch a broken domain, DNS record,
# certificate or gateway, so these cover that path. iris and plag only consume
# the message queue and have no public address, so they are left to in-cluster
# alerts.
locals {
  environment_labels = {
    production = "프로덕션"
    stage      = "스테이지"
  }

  uptime_hosts = {
    production = "codedang.com"
    stage      = "stage.codedang.com"
  }

  uptime_services = {
    frontend = {
      label        = "화면 (frontend)"
      environments = ["production", "stage"]
      url          = "https://%s/"
    }
    # The public problem list also reads the database. Switch to a health
    # endpoint once client-api has one.
    client-api = {
      label        = "사용자 API (client-api)"
      environments = ["production", "stage"]
      url          = "https://%s/api/problem?take=1"
    }
    # admin-api's health endpoint is not exposed publicly. __typename is
    # answered by the GraphQL server without touching the database.
    admin-api = {
      label        = "관리 API (admin-api)"
      environments = ["production", "stage"]
      url          = "https://%s/graphql"
      method       = "POST"
      body         = jsonencode({ query = "{__typename}" })
      headers      = { "Content-Type" = "application/json" }
    }
    # Grafana sends its own alerts, so it is checked from outside: if it goes
    # down, those alerts stop with it.
    grafana = {
      label        = "Grafana"
      environments = ["production", "stage"]
      url          = "https://grafana.%s/api/health"
    }
    n8n = {
      label        = "n8n"
      environments = ["production"]
      url          = "https://n8n.%s/healthz"
    }
    argocd = {
      label        = "Argo CD"
      environments = ["production"]
      url          = "https://argocd.%s/healthz"
    }
    # Headlamp answers 200 for any path with its web app, so this asks the
    # server for its config instead.
    headlamp = {
      label        = "Headlamp"
      environments = ["production", "stage"]
      url          = "https://k8s.%s/config"
    }
  }

  uptime_monitors = merge([
    for service, s in local.uptime_services : {
      for env in s.environments : "${env}-${service}" => merge(s, {
        environment = env
        url         = format(s.url, local.uptime_hosts[env])
      })
    }
  ]...)
}

resource "sentry_uptime_monitor" "service" {
  for_each = local.uptime_monitors

  organization = data.sentry_organization.skkuding.slug
  project      = sentry_project.frontend.slug
  name         = "[${local.environment_labels[each.value.environment]}] ${each.value.label} 접속 확인"
  description  = "서비스 밖에서 ${each.value.url} 에 접속해 정상 응답(200번대)이 오는지 1분마다 확인합니다. 3번 연속 실패하면 장애로 봅니다."

  owner = {
    team_id = sentry_team.codedang.internal_id
  }

  environment        = each.value.environment
  url                = each.value.url
  method             = lookup(each.value, "method", "GET")
  body               = lookup(each.value, "body", null)
  headers            = lookup(each.value, "headers", null)
  interval_seconds   = 60
  timeout_ms         = 10000
  downtime_threshold = 3
  recovery_threshold = 1

  assertion_json = provider::sentry::assertion(
    provider::sentry::op_and(
      provider::sentry::op_status_code_check("greater_than", 199),
      provider::sentry::op_status_code_check("less_than", 300),
    )
  )
}
