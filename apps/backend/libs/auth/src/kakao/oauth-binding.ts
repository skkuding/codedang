import { UnauthorizedException, type ExecutionContext } from '@nestjs/common'
import { AuthGuard } from '@nestjs/passport'
import type { Request, Response } from 'express'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { OAUTH_STATE_COOKIE, OAUTH_STATE_COOKIE_OPTIONS } from '@libs/constants'

const isEqual = (a: unknown, b: unknown) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.length > 0 &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** 요청한 브라우저가 OAuth 시작 시 발급받은 state를 반환합니다. */
export const getOAuthState = (req: Request): string | undefined =>
  req.cookies?.[OAUTH_STATE_COOKIE]

/** oauthToken에 담을 값입니다. state 원본은 URL로 전달되는 토큰에 노출하지 않습니다. */
export const createOAuthBinding = (state: string) =>
  createHash('sha256').update(state).digest('hex')

/** oauthToken이 OAuth를 시작한 브라우저에서 제출되었는지 확인합니다. */
export const isOAuthBindingValid = (
  binding: string | undefined,
  state: string | undefined
) => !!state && isEqual(binding, createOAuthBinding(state))

// Nest silently skips guards whose class has no name, so the guard classes must stay named.

/** OAuth를 시작하는 브라우저에 state 쿠키를 심고, 같은 값을 provider에 전달합니다. */
export const oauthStartGuard = (strategy: string) =>
  class OAuthStartGuard extends AuthGuard(strategy) {
    getAuthenticateOptions(context: ExecutionContext) {
      const state = randomBytes(32).toString('base64url')
      context
        .switchToHttp()
        .getResponse<Response>()
        .cookie(OAUTH_STATE_COOKIE, state, OAUTH_STATE_COOKIE_OPTIONS)
      return { state }
    }
  }

/** 다른 브라우저에서 시작된 callback을 code 교환 전에 거부합니다. */
export const oauthCallbackGuard = (strategy: string) =>
  class OAuthCallbackGuard extends AuthGuard(strategy) {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest<Request>()
      if (!isEqual(req.query.state, getOAuthState(req))) {
        throw new UnauthorizedException('Invalid OAuth state')
      }
      return super.canActivate(context)
    }
  }
