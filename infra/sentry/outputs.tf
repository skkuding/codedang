# The public DSN ships inside the browser bundle, so it is not a secret.
output "frontend_dsn" {
  value = nonsensitive(sentry_key.frontend.dsn["public"])
}

# The node-heartbeat DaemonSet sends check-ins to this URL, with
# ___MONITOR_SLUG___ replaced by the monitor slug. Like the frontend DSN, it
# only identifies the project and is not a secret.
output "infra_crons_url" {
  value = nonsensitive(sentry_key.infra.dsn["crons"])
}
