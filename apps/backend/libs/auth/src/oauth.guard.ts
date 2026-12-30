import { UnauthorizedException, type ExecutionContext } from '@nestjs/common'
import { AuthGuard } from '@nestjs/passport'
import type { Request, Response } from 'express'
import { randomUUID } from 'node:crypto'
import { REFRESH_TOKEN_COOKIE_OPTIONS } from '@libs/constants'

export const OAUTH_STATE_COOKIE = 'oauth_state'

/**
 * Builds the key that signs and verifies an `oauthToken`.
 * Mixing in the state cookie makes a token copied to another browser fail verification.
 *
 * @param {string} jwtSecret - Base JWT secret
 * @param {string} [state] - Value of the `oauth_state` cookie
 * @returns {string} Signing key bound to the browser that started the OAuth flow
 */
export const oauthTokenSecret = (jwtSecret: string, state = '') =>
  `${jwtSecret}:${state}`

/**
 * Creates a Passport guard that accepts an OAuth callback only from the browser that started the flow.
 * The returned class must stay named because Nest silently skips unnamed guard classes.
 *
 * @param {string} strategy - Passport strategy name (e.g. `kakao`, `kakao-link`)
 * @returns Guard class for both the start route and the callback route
 * @throws {UnauthorizedException} If the callback state does not match the state cookie
 */
export const OAuthGuard = (strategy: string) =>
  class OAuthGuard extends AuthGuard(strategy) {
    getAuthenticateOptions(context: ExecutionContext) {
      const { query, cookies } = context.switchToHttp().getRequest<Request>()
      if (query.code) {
        if (!query.state || query.state !== cookies[OAUTH_STATE_COOKIE])
          throw new UnauthorizedException('Invalid OAuth state')
        return
      }

      const state = randomUUID()
      context
        .switchToHttp()
        .getResponse<Response>()
        .cookie(OAUTH_STATE_COOKIE, state, {
          ...REFRESH_TOKEN_COOKIE_OPTIONS,
          path: '/',
          sameSite: 'lax'
        })
      return { state }
    }
  }
