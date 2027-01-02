# The default error monitor Sentry creates for each project. depends_on defers
# the lookup until the project exists.
data "sentry_project_error_monitor" "frontend" {
  organization = data.sentry_organization.skkuding.slug
  project      = sentry_project.frontend.slug

  depends_on = [sentry_project.frontend]
}

# The default monitor tracking every new issue in the project. User feedback
# issues only reach alerts through this one.
data "sentry_project_issue_stream_monitor" "frontend" {
  organization = data.sentry_organization.skkuding.slug
  project      = sentry_project.frontend.slug

  depends_on = [sentry_project.frontend]
}

# Installed from the Sentry UI (see README).
data "sentry_organization_integration" "discord" {
  organization = data.sentry_organization.skkuding.slug
  provider_key = "discord"
  name         = "SKKUDING"
}

locals {
  # The same channels the production and stage Alertmanagers post to. Stage
  # runs on less reliable servers, so it skips email.
  alert_destinations = {
    production = {
      discord_channel_id = "1498125839932330126" # #watch-status-monitoring-production
      email              = true
    }
    stage = {
      discord_channel_id = "1479798713835589774" # #watch-status-monitoring-stage
      email              = false
    }
  }

  alert_actions = {
    for env, d in local.alert_destinations : env => concat(
      [
        {
          discord = {
            integration_id = data.sentry_organization_integration.discord.id
            channel_id     = d.discord_channel_id
            tags           = "environment"
          }
        },
      ],
      d.email ? [
        {
          email = {
            target_type = "team"
            target_id   = sentry_team.codedang.internal_id
          }
        },
      ] : [],
    )
  }
}

# Emails new and regressed frontend issues from production. Remove it if issue
# notifications become too noisy.
resource "sentry_alert" "frontend_issues" {
  organization = data.sentry_organization.skkuding.slug
  name         = "codedang-frontend: new or regressed issues"

  monitor_ids       = [data.sentry_project_error_monitor.frontend.id]
  frequency_minutes = 30
  environment       = "production"

  trigger_conditions = [
    { first_seen_event = {} },
    { regression_event = {} },
  ]

  action_filters = [
    {
      logic_type = "any"
      actions = [
        {
          email = {
            target_type      = "issue_owners"
            fallthrough_type = "ActiveMembers"
          }
        },
      ]
    },
  ]
}

# Notifies when a service goes down, goes down again, and recovers.
resource "sentry_alert" "uptime" {
  for_each = local.alert_destinations

  organization = data.sentry_organization.skkuding.slug
  name         = "[${local.environment_labels[each.key]}] 서비스 접속 장애"

  monitor_ids = [
    for key, m in sentry_uptime_monitor.service : m.id
    if local.uptime_monitors[key].environment == each.key
  ]
  # Each monitor has one issue that is resolved on recovery and regressed on
  # the next downtime. Throttling would drop a recovery or recurrence that
  # follows within the window.
  frequency_minutes = 0
  environment       = each.key

  trigger_conditions = [
    { first_seen_event = {} },
    { regression_event = {} },
    { issue_resolved_trigger = {} },
  ]

  action_filters = [
    {
      logic_type = "any"
      actions    = local.alert_actions[each.key]
    },
  ]
}

# Notifies on every new user feedback report.
resource "sentry_alert" "feedback" {
  for_each = local.alert_destinations

  organization = data.sentry_organization.skkuding.slug
  name         = "[${local.environment_labels[each.key]}] 사용자 제보"

  monitor_ids       = [data.sentry_project_issue_stream_monitor.frontend.id]
  frequency_minutes = 5
  environment       = each.key

  trigger_conditions = [
    { first_seen_event = {} },
  ]

  action_filters = [
    {
      logic_type = "all"
      conditions = [
        # Sentry's issue category for user feedback. Sentry stores
        # include = false (exclude the category) when it is omitted.
        { issue_category = { value = 6, include = true } },
      ]
      actions = local.alert_actions[each.key]
    },
  ]
}

# Notifies when a server stops sending check-ins, stops again, and recovers.
resource "sentry_alert" "node_heartbeat" {
  for_each = local.alert_destinations

  organization = data.sentry_organization.skkuding.slug
  name         = "[${local.environment_labels[each.key]}] 서버 신호 끊김"

  monitor_ids = [
    for node, m in sentry_cron_monitor.node : m.id
    if local.heartbeat_monitors[node].environment == each.key
  ]
  # Each monitor has one issue that is resolved on recovery and regressed on
  # the next miss. Throttling would drop a recovery or recurrence that follows
  # within the window.
  frequency_minutes = 0
  environment       = each.key

  trigger_conditions = [
    { first_seen_event = {} },
    { regression_event = {} },
    { issue_resolved_trigger = {} },
  ]

  action_filters = [
    {
      logic_type = "any"
      actions    = local.alert_actions[each.key]
    },
  ]
}
