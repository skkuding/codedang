import { feedbackIntegration, init } from '@sentry/nextjs'

// Errors only. Tracing is not enabled here (no tracesSampleRate).
init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
  // Send events to a same-origin path served by the Next server
  // (serveTunnelIntegration in instrumentation.ts), so ad blockers that block
  // sentry.io do not drop them.
  tunnel: true,
  integrations: [
    // In-page bug report button. Reports carry an optional screenshot.
    feedbackIntegration({
      showBranding: false,
      colorScheme: 'light',
      // Styled in app/globals.css (#sentry-feedback).
      showName: false,
      showEmail: false,
      triggerLabel: '버그 제보',
      formTitle: '버그 제보',
      messageLabel: '어떤 문제가 있었나요?',
      messagePlaceholder:
        '어느 화면에서 무엇을 했을 때 어떤 문제가 생겼는지 적어 주세요.',
      isRequiredLabel: '(필수)',
      addScreenshotButtonLabel: '스크린샷 추가',
      removeScreenshotButtonLabel: '스크린샷 삭제',
      highlightToolText: '강조',
      hideToolText: '가리기',
      removeHighlightText: '지우기',
      submitButtonLabel: '보내기',
      cancelButtonLabel: '취소',
      successMessageText: '제보해 주셔서 감사합니다!'
    })
  ]
})
