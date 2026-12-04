import { init, replayIntegration } from '@sentry/nextjs'

// Errors and session replays. Tracing is not enabled here (no tracesSampleRate).
init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
  // Send events to a same-origin path served by the Next server
  // (serveTunnelIntegration in instrumentation.ts), so ad blockers that block
  // sentry.io do not drop them.
  tunnel: true,
  // Replays mask all text and input values and block media (SDK defaults), so
  // recordings do not show source code, student IDs or names. Unmask only
  // elements that hold neither: an unmasked element exposes all text inside it.
  integrations: [replayIntegration()],
  // Record 10% of sessions in full. Buffer the rest in memory and send the
  // last minute of them only when an error occurs.
  replaysSessionSampleRate: 0.1,
  replaysOnErrorSampleRate: 1.0
})
