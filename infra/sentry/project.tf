resource "sentry_project" "frontend" {
  organization = data.sentry_organization.skkuding.slug
  teams        = [sentry_team.codedang.slug]

  name     = "codedang-frontend"
  slug     = "codedang-frontend"
  platform = "javascript-nextjs"

  # Alert rules and client keys are declared in Terraform instead of being
  # created implicitly by Sentry.
  default_rules = false
  default_key   = false
}

resource "sentry_key" "frontend" {
  organization = data.sentry_organization.skkuding.slug
  project      = sentry_project.frontend.slug

  name = "codedang-frontend"
}

# Receives check-ins from the clusters' servers, so server alerts stay out of
# the frontend project's issue list.
resource "sentry_project" "infra" {
  organization = data.sentry_organization.skkuding.slug
  teams        = [sentry_team.codedang.slug]

  name     = "codedang-infra"
  slug     = "codedang-infra"
  platform = "other"

  default_rules = false
  default_key   = false
}

resource "sentry_key" "infra" {
  organization = data.sentry_organization.skkuding.slug
  project      = sentry_project.infra.slug

  name = "codedang-infra"
}
