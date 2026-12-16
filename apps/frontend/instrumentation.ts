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
  }

  // Not initialized for the edge runtime (middleware). Sentry would clear a
  // timer after every middleware run, and the Next.js 15 edge sandbox copies
  // its ever-growing timer list on each clear (vercel/next.js#95094), slowing
  // down every request.
}

// Reports errors thrown while rendering on the server (Server Components,
// route handlers).
export const onRequestError = captureRequestError
