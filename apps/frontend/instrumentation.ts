import { captureRequestError } from '@sentry/nextjs'

// Errors only. Server traces belong to Grafana, so tracesSampleRate stays
// unset and no spans are sent to Sentry.
const options = {
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT
}

export const register = async () => {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { init, serveTunnelIntegration } = await import('@sentry/nextjs')
    init({
      ...options,
      // Forwards browser events sent with `tunnel: true` to Sentry. Answers
      // before the request reaches Next.js, so middleware does not run.
      integrations: [serveTunnelIntegration()]
    })

    const { startRuntimeMetrics } = await import('./instrumentation-node')
    startRuntimeMetrics()
  }

  // Not initialized for the edge runtime (middleware). Sentry would clear a
  // timer after every middleware run, and the Next.js 15 edge sandbox copies
  // its ever-growing timer list on each clear (vercel/next.js#95094), slowing
  // down every request.
  // TODO: Initialize Sentry for the edge runtime again after upgrading to
  // Next.js 16.3.0 or later, which fixes the timer list (vercel/next.js#96161).
}

// Reports errors thrown while rendering on the server (Server Components,
// route handlers).
export const onRequestError = captureRequestError
