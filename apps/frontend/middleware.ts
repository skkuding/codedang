import { encode, getToken } from 'next-auth/jwt'
import { NextResponse, type NextRequest } from 'next/server'
import { getJWTFromResponse } from './libs/auth/getJWTFromResponse'
import { baseUrl } from './libs/constants'

const sessionCookieName = process.env.NEXTAUTH_URL?.startsWith('https://')
  ? '__Secure-next-auth.session-token'
  : 'next-auth.session-token'

export const middleware = async (req: NextRequest) => {
  const token = await getToken({
    req,
    secret: process.env.NEXTAUTH_SECRET
  })

  const { pathname } = req.nextUrl

  const isCourseDetailPath = /^\/course\/.+/.test(pathname)
  const isBlueprintPath = /^\/admin\/course\/blueprint(?:\/|$)/.test(pathname)

  if ((isCourseDetailPath || isBlueprintPath) && !token) {
    const loginUrl = new URL('/login', req.url)
    loginUrl.searchParams.set(
      'redirectUrl',
      isBlueprintPath ? `${pathname}${req.nextUrl.search}` : pathname
    )
    return NextResponse.redirect(loginUrl)
  }

  if (req.nextUrl.searchParams.get('isPWA') === 'true') {
    console.log(
      JSON.stringify(
        {
          event: 'PWA',
          timestamp: new Date().toISOString(),
          path: pathname,
          user: {
            username: token?.username,
            name: token?.name,
            role: token?.role
          },
          ip: req.headers.get('x-real-ip'),
          userAgent: req.headers.get('user-agent'),
          referer: req.headers.get('referer')
        },
        null,
        0
      )
    )
  }

  if (token && token.accessTokenExpires <= Date.now()) {
    // Handle unauthorized access to admin page
    // if (
    //   req.nextUrl.pathname.startsWith('/admin') &&
    //   (!token || token.role === 'User')
    // ) {
    //   return NextResponse.redirect(new URL('/', req.url))
    // }

    // Handle reissue of access token
    try {
      const reissueRes = await fetch(`${baseUrl}/auth/reissue`, {
        headers: {
          cookie: `refresh_token=${token.refreshToken}`
        },
        cache: 'no-store'
      })

      if (reissueRes.status === 409) {
        return NextResponse.next()
      }

      if (!reissueRes.ok) {
        throw new Error('Failed to reissue token')
      }

      // If reissue is successful, update session token.
      const {
        accessToken,
        refreshToken,
        accessTokenExpires,
        refreshTokenExpires
      } = getJWTFromResponse(reissueRes)
      const newToken = await encode({
        secret: process.env.NEXTAUTH_SECRET as string,
        token: {
          ...token,
          accessToken,
          refreshToken,
          accessTokenExpires,
          refreshTokenExpires
        },
        maxAge: 24 * 60 * 60 // 24 hours
      })

      req.cookies.set(sessionCookieName, newToken)

      const reissuedResponse = NextResponse.next({
        request: {
          headers: new Headers(req.headers)
        }
      })
      reissuedResponse.cookies.set(sessionCookieName, newToken, {
        maxAge: 24 * 60 * 60,
        secure:
          process.env.APP_ENV === 'production' ||
          process.env.APP_ENV === 'stage',
        httpOnly: true,
        sameSite: 'lax'
      })

      return reissuedResponse
    } catch {
      // If reissue is failed, delete session token.
      req.cookies.delete(sessionCookieName)

      if (isBlueprintPath) {
        const loginUrl = new URL('/login', req.url)
        loginUrl.searchParams.set(
          'redirectUrl',
          `${pathname}${req.nextUrl.search}`
        )
        const deletedResponse = NextResponse.redirect(loginUrl)
        deletedResponse.cookies.delete({
          name: sessionCookieName,
          secure: sessionCookieName.startsWith('__Secure-')
        })

        return deletedResponse
      }

      const deletedResponse = NextResponse.next({
        request: {
          headers: new Headers(req.headers)
        }
      })
      deletedResponse.cookies.delete(sessionCookieName)

      return deletedResponse
    }
  }
}
