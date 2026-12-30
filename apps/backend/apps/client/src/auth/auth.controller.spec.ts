import type { INestApplication } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Test, type TestingModule } from '@nestjs/testing'
import { expect } from 'chai'
import type { NextFunction, Request, Response } from 'express'
import { request, type IncomingMessage } from 'node:http'
import { stub } from 'sinon'
import { KakaoLinkStrategy, KakaoStrategy } from '@libs/auth'
import { OAUTH_STATE_COOKIE } from '@libs/constants'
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
    const req = {
      user: { kakaoId: 'kakao-id' },
      cookies: { [OAUTH_STATE_COOKIE]: 'state' }
    }
    const callback = (redirect = stub()) =>
      controller.kakaoLinkCallback({ redirect } as never, req as never)

    it('should redirect with already-linked error on duplicate', async () => {
      kakaoLink.rejects(new DuplicateFoundException('kakao OAuth account'))
      const redirect = stub()
      await callback(redirect)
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
    let baseUrl: string

    const get = (path: string) =>
      new Promise<IncomingMessage>((resolve, reject) => {
        request(`${baseUrl}${path}`, (res) => {
          res.resume()
          resolve(res)
        })
          .on('error', reject)
          .end()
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
      app.use((req: Request, _res: Response, next: NextFunction) => {
        req.cookies = { [OAUTH_STATE_COOKIE]: 'state' }
        next()
      })
      await app.listen(0, '127.0.0.1')
      baseUrl = await app.getUrl()
    })

    after(async () => {
      await app.close()
    })

    for (const path of ['/auth/kakao', '/auth/kakao/link']) {
      it(`GET ${path} should bind the provider state to the browser`, async () => {
        const res = await get(path)

        const location = new URL(res.headers.location!)
        const state = location.searchParams.get('state')
        expect(location.host).to.equal('kauth.kakao.com')
        expect(state).to.be.ok
        expect(res.headers['set-cookie']?.[0]).to.include(
          `${OAUTH_STATE_COOKIE}=${state};`
        )
      })
    }

    for (const path of ['/auth/kakao-callback', '/auth/kakao-link-callback']) {
      it(`GET ${path} should reject a state from another browser`, async () => {
        expect(
          (await get(`${path}?code=code&state=other`)).statusCode
        ).to.equal(401)
        expect((await get(`${path}?code=code`)).statusCode).to.equal(401)
      })
    }
  })
})
