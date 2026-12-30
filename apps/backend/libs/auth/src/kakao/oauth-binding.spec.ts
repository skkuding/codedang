import { UnauthorizedException, type ExecutionContext } from '@nestjs/common'
import { expect } from 'chai'
import { stub } from 'sinon'
import { OAUTH_STATE_COOKIE } from '@libs/constants'
import {
  createOAuthBinding,
  isOAuthBindingValid,
  oauthCallbackGuard,
  oauthStartGuard
} from './oauth-binding'

const createContext = (req: object, res: object = {}) =>
  ({
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res })
  }) as unknown as ExecutionContext

describe('OAuth browser binding', () => {
  it('should send the state stored in the cookie to the provider', () => {
    const cookie = stub()
    const guard = new (oauthStartGuard('kakao'))()

    const { state } = guard.getAuthenticateOptions(
      createContext({}, { cookie })
    )

    expect(cookie.calledOnceWith(OAUTH_STATE_COOKIE, state)).to.be.true
    expect(cookie.firstCall.args[2]).to.include({
      httpOnly: true,
      sameSite: 'lax'
    })
  })

  for (const [name, query, cookies] of [
    ['the cookie is missing', { state: 'state' }, {}],
    ['the state is missing', {}, { [OAUTH_STATE_COOKIE]: 'state' }],
    ['both are missing', {}, {}],
    ['they differ', { state: 'other' }, { [OAUTH_STATE_COOKIE]: 'state' }]
  ] as const) {
    it(`should reject the callback when ${name}`, () => {
      const guard = new (oauthCallbackGuard('kakao'))()
      expect(() =>
        guard.canActivate(createContext({ query, cookies }))
      ).to.throw(UnauthorizedException)
    })
  }

  it('should accept only the binding created from the same state', () => {
    const binding = createOAuthBinding('state')
    expect(isOAuthBindingValid(binding, 'state')).to.be.true
    expect(isOAuthBindingValid(binding, 'other')).to.be.false
    expect(isOAuthBindingValid(binding, undefined)).to.be.false
    expect(isOAuthBindingValid(undefined, 'state')).to.be.false
  })
})
