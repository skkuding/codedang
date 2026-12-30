import { HttpService } from '@nestjs/axios'
import { CACHE_MANAGER } from '@nestjs/cache-manager'
import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { JwtService, type JwtVerifyOptions } from '@nestjs/jwt'
import type KeyvRedis from '@keyv/redis'
import { Role, type Provider } from '@prisma/client'
import { AxiosError } from 'axios'
import { Cache } from 'cache-manager'
import type { Response } from 'express'
import { randomUUID } from 'node:crypto'
import {
  createOAuthBinding,
  isOAuthBindingValid,
  JwtAuthService,
  type JwtPayload
} from '@libs/auth'
import { refreshTokenCacheKey } from '@libs/cache'
import {
  ACCESS_TOKEN_EXPIRE_TIME,
  OAUTH_TOKEN_EXPIRE_TIME,
  REFRESH_TOKEN_COOKIE_OPTIONS,
  REFRESH_TOKEN_EXPIRE_TIME
} from '@libs/constants'
import {
  DuplicateFoundException,
  EntityNotExistException,
  InvalidJwtTokenException,
  UnidentifiedException
} from '@libs/exception'
import { PrismaService } from '@libs/prisma'
import { UserService } from '@client/user/user.service'
import type { LoginUserDto } from './dto/login-user.dto'
import type { SocialLinkDto } from './dto/social-link.dto'
import type {
  GithubUser,
  KakaoUser,
  OAuthTokenPayload
} from './interface/social-user.interface'

const RECENTLY_CONSUMED_REFRESH_TOKEN_TTL_SECONDS = 10

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name)

  constructor(
    private readonly config: ConfigService,
    private readonly jwtService: JwtService,
    private readonly jwtAuthService: JwtAuthService,
    private readonly userService: UserService,
    private readonly prisma: PrismaService,
    private readonly httpService: HttpService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache
  ) {}

  async issueJwtTokens(loginUserDto: LoginUserDto, isSocialUser?: boolean) {
    const user = await this.userService
      .getUserCredential(loginUserDto.username)
      .catch((error) => {
        if (error instanceof EntityNotExistException) return null
        throw error
      })
    if (!user) {
      await this.jwtAuthService.verifyAgainstDummy(loginUserDto.password)
      throw new UnidentifiedException('username or password')
    }

    const isValidUser = await this.jwtAuthService.isValidUser(
      user,
      loginUserDto.password,
      isSocialUser
    )

    if (!isValidUser) {
      throw new UnidentifiedException('username or password')
    }

    const isValidRole =
      user.role && Object.values(Role).includes(user.role as Role)

    if (!isValidRole) {
      throw new UnidentifiedException('invalid or empty role')
    }

    await this.userService.updateLastLogin(user.username)

    return await this.createJwtTokens(user.id, user.username, user.role)
  }

  async updateJwtTokens(refreshToken: string) {
    const { userId, username, userRole, tokenType } =
      await this.verifyJwtToken(refreshToken)
    if (tokenType !== 'refresh') {
      throw new InvalidJwtTokenException('Invalid refresh token type')
    }
    const tokens = await this.createJwtTokens(userId, username, userRole)
    try {
      const consumeResult = await this.consumeRefreshToken(refreshToken, userId)
      if (consumeResult === 'recently-consumed') {
        throw new ConflictException('Refresh token was recently rotated')
      }
      if (consumeResult === 'missing') {
        throw new InvalidJwtTokenException('Unidentified refresh token')
      }
      return tokens
    } catch (error) {
      try {
        await this.deleteRefreshToken(userId, tokens.refreshToken)
      } catch {
        this.logger.warn('Failed to delete unused replacement refresh token')
      }
      throw error
    }
  }

  async verifyJwtToken(token: string, options: JwtVerifyOptions = {}) {
    const jwtVerifyOptions = {
      secret: this.config.get('JWT_SECRET'),
      ...options
    }
    try {
      return await this.jwtService.verifyAsync(token, jwtVerifyOptions)
    } catch (error) {
      throw new InvalidJwtTokenException(error.message)
    }
  }

  async consumeRefreshToken(refreshToken: string, userId: number) {
    const store = this.cacheManager.stores[0].store as KeyvRedis<unknown>
    const client = await store.getClient()
    const tokenKey = refreshTokenCacheKey(userId, refreshToken)
    const result = await client.eval(
      `if redis.call('GETDEL', KEYS[1]) then
         redis.call('SET', KEYS[2], '1', 'EX', ARGV[1])
         return 1
       end
       if redis.call('EXISTS', KEYS[2]) == 1 then return 2 end
       return 0`,
      {
        keys: [tokenKey, `${tokenKey}:consumed`],
        arguments: [String(RECENTLY_CONSUMED_REFRESH_TOKEN_TTL_SECONDS)]
      }
    )
    if (result === 1) return 'consumed'
    if (result === 2) return 'recently-consumed'
    return 'missing'
  }

  async createJwtTokens(userId: number, username: string, userRole: string) {
    const payload = { userId, username, userRole }
    const accessToken = await this.jwtService.signAsync(
      { ...payload, tokenType: 'access' } satisfies JwtPayload,
      {
        expiresIn: ACCESS_TOKEN_EXPIRE_TIME
      }
    )
    const refreshToken = await this.jwtService.signAsync(
      { ...payload, tokenType: 'refresh' } satisfies JwtPayload,
      {
        expiresIn: REFRESH_TOKEN_EXPIRE_TIME,
        jwtid: randomUUID()
      }
    )

    // userId: refreshToken을 key로 cache에 저장
    await this.cacheManager.set(
      refreshTokenCacheKey(userId, refreshToken),
      1,
      REFRESH_TOKEN_EXPIRE_TIME * 1000 // milliseconds
    )

    return { accessToken, refreshToken }
  }

  async deleteRefreshToken(userId: number, refreshToken: string) {
    return await this.cacheManager.del(
      refreshTokenCacheKey(userId, refreshToken)
    )
  }

  async socialLink(userId: number, dto: SocialLinkDto, oauthState?: string) {
    const { oauthId, provider, binding } = await this.verifyOAuthToken(
      dto.oauthToken
    )
    if (!isOAuthBindingValid(binding, oauthState))
      throw new InvalidJwtTokenException('OAuth token issued to other browser')

    const existingProvider = await this.prisma.userOAuth.findUnique({
      where: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        userId_provider: {
          userId,
          provider
        }
      }
    })
    if (existingProvider)
      throw new DuplicateFoundException(`${provider} OAuth provider`)

    const existingOAuth = await this.prisma.userOAuth.findUnique({
      where: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        id_provider: {
          id: oauthId,
          provider
        }
      }
    })
    if (existingOAuth)
      throw new DuplicateFoundException(`${provider} OAuth account`)

    await this.userService.createUserOAuth(userId, provider, oauthId)
  }

  async socialUnlink(userId: number, provider: Provider) {
    const userOAuth = await this.prisma.userOAuth.findUnique({
      where: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        userId_provider: {
          userId,
          provider
        }
      }
    })

    if (!userOAuth)
      throw new EntityNotExistException(`${provider} OAuth provider`)

    if (provider === 'kakao') {
      try {
        await this.httpService.axiosRef({
          url: 'https://kapi.kakao.com/v1/user/unlink',
          method: 'POST',
          headers: {
            Authorization: `KakaoAK ${this.config.getOrThrow('KAKAO_ADMIN_KEY')}`,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': `application/x-www-form-urlencoded;charset=utf-8`
          },

          data: new URLSearchParams({
            // eslint-disable-next-line @typescript-eslint/naming-convention
            target_id_type: 'user_id',
            // eslint-disable-next-line @typescript-eslint/naming-convention
            target_id: userOAuth.id
          })
        })
      } catch (error) {
        if (error instanceof AxiosError) {
          const errorCode = error.response?.data?.code
          // -101: 카카오계정 미연결 사용자 (이미 연결 해제된 경우)
          // https://developers.kakao.com/docs/ko/rest-api/error-code#kakaologin
          if (errorCode === -101) {
            this.logger.warn(`Kakao already unlinked for userId: ${userId}`)
          } else {
            this.logger.error(`Kakao unlink failed for userId: ${userId}`)
            throw error
          }
        } else throw error
      }
    }

    await this.prisma.userOAuth.delete({
      where: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        userId_provider: {
          userId,
          provider
        }
      }
    })
  }

  async githubLogin(res: Response, githubUser: GithubUser) {
    const { githubId } = githubUser

    const userOAuth = await this.prisma.userOAuth.findFirst({
      where: {
        id: githubId.toString(),
        provider: 'github'
      }
    })

    if (!userOAuth) {
      // 소셜 회원가입 페이지 url 전달
      // TODO: 소셜 회원가입 페이지 url 확정되면 여기에 삽입
      return {
        signUpUrl: `https://codedang.com/social-signup?provider=github&id=${githubUser.githubId}}&email=${githubUser.email}`
      }
    }

    const user = await this.prisma.user.findFirst({
      where: {
        id: userOAuth.userId
      }
    })

    if (!user) {
      throw new UnidentifiedException('user')
    }

    const jwtTokens = await this.issueJwtTokens(
      {
        username: user.username,
        password: user.password
      },
      true
    )

    res.setHeader('authorization', `Bearer ${jwtTokens.accessToken}`)
    res.cookie(
      'refresh_token',
      jwtTokens.refreshToken,
      REFRESH_TOKEN_COOKIE_OPTIONS
    )
  }

  async kakaoLogin(kakaoUser: KakaoUser, oauthState: string) {
    const { kakaoId } = kakaoUser

    const userOAuth = await this.prisma.userOAuth.findUnique({
      where: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        id_provider: {
          id: kakaoId,
          provider: 'kakao'
        }
      }
    })

    if (!userOAuth) {
      const oauthToken = await this.jwtService.signAsync(
        {
          oauthId: kakaoId,
          provider: 'kakao',
          binding: createOAuthBinding(oauthState)
        } satisfies OAuthTokenPayload,
        { expiresIn: OAUTH_TOKEN_EXPIRE_TIME }
      )
      return {
        oauthToken
      }
    }

    const user = await this.prisma.user.findUnique({
      where: {
        id: userOAuth.userId
      }
    })

    if (!user) {
      throw new UnidentifiedException('user')
    }

    await this.userService.updateLastLogin(user.username)
    const jwtTokens = await this.createJwtTokens(
      user.id,
      user.username,
      user.role
    )

    return { jwtTokens }
  }

  async kakaoLink(kakaoUser: KakaoUser, oauthState: string) {
    const { kakaoId } = kakaoUser

    const userOAuth = await this.prisma.userOAuth.findUnique({
      where: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        id_provider: {
          id: kakaoId,
          provider: 'kakao'
        }
      }
    })

    if (userOAuth) {
      throw new DuplicateFoundException('kakao OAuth account')
    }

    const oauthToken = await this.jwtService.signAsync(
      {
        oauthId: kakaoId,
        provider: 'kakao',
        binding: createOAuthBinding(oauthState)
      } satisfies OAuthTokenPayload,
      { expiresIn: OAUTH_TOKEN_EXPIRE_TIME }
    )
    return { oauthToken }
  }

  private async verifyOAuthToken(token: string) {
    try {
      return await this.jwtService.verifyAsync<OAuthTokenPayload>(token, {
        secret: this.config.get('JWT_SECRET')
      })
    } catch (error) {
      throw new InvalidJwtTokenException(error.message)
    }
  }
}
