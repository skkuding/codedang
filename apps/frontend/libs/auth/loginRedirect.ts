const STORAGE_KEY = 'social-login-redirect'

export const getSafeRedirectPath = (redirectUrl: string | null) => {
  try {
    const url = new URL(redirectUrl || '/', window.location.origin)

    if (
      url.origin === window.location.origin &&
      (url.protocol === 'http:' || url.protocol === 'https:')
    ) {
      return url.pathname.startsWith('//')
        ? '/'
        : `${url.pathname}${url.search}${url.hash}`
    }
  } catch {
    return '/'
  }
  return '/'
}

export const saveSocialLoginRedirect = (path: string) => {
  sessionStorage.setItem(STORAGE_KEY, path)
}

export const consumeSocialLoginRedirect = () => {
  const path = sessionStorage.getItem(STORAGE_KEY)
  sessionStorage.removeItem(STORAGE_KEY)
  return getSafeRedirectPath(path)
}
