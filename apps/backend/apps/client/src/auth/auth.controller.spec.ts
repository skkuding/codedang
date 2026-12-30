import type { INestApplication } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Test, type TestingModule } from '@nestjs/testing'
import { expect } from 'chai'
import * as cookieParser from 'cookie-parser'
import { stub } from 'sinon'
import {
  KakaoLinkStrategy,
  KakaoStrategy,
  OAUTH_STATE_COOKIE
} from '@libs/auth'
import { DuplicateFoundException } from '@libs/exception'
import { AuthController } from './auth.controller'
import { AuthService } from './auth.service'

describe('AuthController', () => {
  let controller: AuthController
  const kakaoLink = stub()

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: { kakaoLink } },
        {
          provide: ConfigService,
          useValue: { getOrThrow: () => 'https://front' }
        }
      ]
    }).compile()
    controller = module.get<AuthController>(AuthController)
  })

  it('should be defined', () => {
    expect(controller).to.be.ok
  })

  describe('kakaoLinkCallback', () => {
    const redirect = stub()
    const callback = () =>
      controller.kakaoLinkCallback(
        { redirect } as never,
        { cookies: {} } as never
      )

    it('should redirect with already-linked error on duplicate', async () => {
      kakaoLink.rejects(new DuplicateFoundException('kakao OAuth account'))
      await callback()
      expect(
        redirect.calledOnceWith('https://front/settings?error=already-linked')
      ).to.be.true
    })

    it('should propagate other failures', async () => {
      kakaoLink.rejects(new Error('db down'))
      await expect(callback()).to.be.rejectedWith('db down')
    })
  })

  describe('Kakao OAuth routes', () => {
    let app: INestApplication
    const get = async (path: string, state?: string) =>
      fetch(`${await app.getUrl()}/auth/${path}`, {
        redirect: 'manual',
        headers:
          state === undefined
            ? {}
            : { cookie: `${OAUTH_STATE_COOKIE}=${state}` }
      })

    before(async () => {
      const module = await Test.createTestingModule({
        controllers: [AuthController],
        providers: [
          KakaoStrategy,
          KakaoLinkStrategy,
          { provide: AuthService, useValue: {} },
          {
            provide: ConfigService,
            useValue: { get: () => 'id', getOrThrow: () => 'https://callback' }
          }
        ]
      }).compile()
      app = module.createNestApplication({ logger: false })
      app.use(cookieParser())
      await app.listen(0, '127.0.0.1')
    })

    after(() => app.close())

    for (const path of ['kakao', 'kakao/link']) {
      it(`GET ${path} should bind the state to the browser`, async () => {
        const { headers } = await get(path)
        const state = new URL(headers.get('location')!).searchParams.get(
          'state'
        )
        expect(state).to.be.ok
        expect(headers.get('set-cookie'))
          .to.include(`${OAUTH_STATE_COOKIE}=${state};`)
          .and.include('HttpOnly; SameSite=Lax')
      })
    }

    for (const path of ['kakao-callback', 'kakao-link-callback']) {
      it(`GET ${path} should reject a state from another browser`, async () => {
        for (const [query, cookie] of [
          ['&state=other', 'state'],
          ['&state=state', undefined],
          ['&state=', ''],
          ['', 'state'],
          ['', undefined]
        ]) {
          const res = await get(`${path}?code=code${query}`, cookie)
          expect(res.status).to.equal(401)
        }
      })
    }
  })
})
