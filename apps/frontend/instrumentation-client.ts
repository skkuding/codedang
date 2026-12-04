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
      // `primary` in tailwind.config.ts. The widget renders in a shadow DOM,
      // so Tailwind classes do not reach it.
      themeLight: { accentBackground: '#3581FA' },
      showName: false,
      showEmail: false,
      triggerLabel: '버그 제보',
      triggerAriaLabel: '버그 제보하기',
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
      confirmButtonLabel: '확인',
      successMessageText: '제보해 주셔서 감사합니다!',
      errorEmptyMessageText: '내용을 적어 주세요.',
      errorNoClientText: '지금은 제보를 보낼 수 없어요.',
      errorTimeoutText: '전송 시간이 초과됐어요. 다시 시도해 주세요.',
      errorForbiddenText: '이 사이트에서는 제보를 보낼 수 없어요.',
      errorGenericText: '제보를 보내지 못했어요. 다시 시도해 주세요.'
    })
  ]
})
