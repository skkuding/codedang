import { CACHE_MANAGER } from '@nestjs/cache-manager'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { JwtService, type JwtVerifyOptions } from '@nestjs/jwt'
import type KeyvRedis from '@keyv/redis'
import {
  JobType,
  type Provider,
  type User,
  type UserProfile
} from '@prisma/client'
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library'
import { hash } from 'argon2'
import { Cache } from 'cache-manager'
import { randomInt } from 'crypto'
import type { Request } from 'express'
import { ExtractJwt } from 'passport-jwt'
import { type AuthenticatedRequest, JwtAuthService } from '@libs/auth'
import {
  emailAuthenticationPinCacheKey,
  emailSendCountCacheKey
} from '@libs/cache'
import { EMAIL_AUTH_EXPIRE_TIME, ARGON2_HASH_OPTION } from '@libs/constants'
import {
  ConflictFoundException,
  DuplicateFoundException,
  EntityNotExistException,
  InvalidJwtTokenException,
  TooManyRequestsException,
  UnidentifiedException,
  UnprocessableDataException
} from '@libs/exception'
import { runInBackground } from '@libs/logger'
import { PrismaService } from '@libs/prisma'
import type {
  OAuthTokenMetadata,
  OAuthTokenPayload
} from '@client/auth/interface/social-user.interface'
import { EmailService } from '@client/email/email.service'
import { GroupService } from '@client/group/group.service'
import type { EmailAuthenticationPinDto } from './dto/email-auth-pin.dto'
import type { NewPasswordDto } from './dto/newPassword.dto'
import type { SignUpDto } from './dto/signup.dto'
import type { UpdateUserEmailDto } from './dto/update-user-email.dto'
import type { UpdateUserDto } from './dto/updateUser.dto'
import type { UserEmailDto } from './dto/userEmail.dto'
import type { UsernameDto } from './dto/username.dto'
import type { CreateUserProfileData } from './interface/create-userprofile.interface'
import type {
  EmailAuthJwtPayload,
  EmailAuthJwtObject
} from './interface/jwt.interface'

const PIN_SENT_MESSAGE =
  'Email authentication pin is sent to your email address'
const USERNAME_SENT_MESSAGE = 'sent to your email if registered'

const HOUR_IN_MS = 60 * 60 * 1000
const DEFAULT_PIN_MAX_ATTEMPTS = 3
const DEFAULT_PIN_SEND_COOLDOWN_SECONDS = 60
const DEFAULT_PIN_SEND_HOURLY_LIMIT = 5
const DEFAULT_PIN_SEND_DAILY_LIMIT = 10
const DEFAULT_PIN_SEND_DAILY_TOTAL_LIMIT = 30
const DEFAULT_USERNAME_SEND_HOURLY_LIMIT = 3
const DEFAULT_USERNAME_SEND_HOURLY_TOTAL_LIMIT = 10

const INCREASE_COUNT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return count
`
const SAVE_PIN_SCRIPT = `
redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1], 'pin', ARGV[1], 'attempts', 0)
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 1
`
// Lookup, counting, and deletion run as one script so a newly saved pin cannot be removed by a stale attempt.
const VERIFY_PIN_SCRIPT = `
local pin = redis.call('HGET', KEYS[1], 'pin')
if not pin then return 0 end
local attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
local maxAttempts = tonumber(ARGV[2])
if attempts <= maxAttempts and pin == ARGV[1] then return 1 end
if attempts >= maxAttempts then redis.call('DEL', KEYS[1]) end
return 0
`

@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name)

  constructor(
    @Inject(CACHE_MANAGER) private cacheManager: Cache,

    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    private readonly groupService: GroupService,
    private readonly jwtAuthService: JwtAuthService
  ) {}

  /**
   * 이메일 주소에 해당하는 사용자 이름을 조회합니다.
   *
   * @param {string} email
   * @returns 조회한 사용자 이름
   */
  async getUsernameByEmail({ email }: UserEmailDto) {
    const username = await this.prisma.user.findUniqueOrThrow({
      where: {
        email
      },
      select: {
        username: true,
        id: true,
        userProfile: {
          select: {
            realName: true
          }
        }
      }
    })

    this.logger.debug(username, 'getUsernameByEmail')
    return username
  }

  async sendUsernameByEmail({ email }: UserEmailDto, ip: string) {
    const count = await this.increaseCount(
      emailSendCountCacheKey(email, `username:hour:${ip}`),
      HOUR_IN_MS
    )
    const limit = this.getPositiveIntConfig(
      'EMAIL_AUTH_USERNAME_SEND_HOURLY_LIMIT',
      DEFAULT_USERNAME_SEND_HOURLY_LIMIT
    )

    if (count > limit) {
      throw new TooManyRequestsException()
    }

    // Caps sends per email across all IPs so that using many IPs cannot multiply username emails.
    const totalCount = await this.increaseCount(
      emailSendCountCacheKey(email, 'username:hour:total'),
      HOUR_IN_MS
    )
    const totalLimit = this.getPositiveIntConfig(
      'EMAIL_AUTH_USERNAME_SEND_HOURLY_TOTAL_LIMIT',
      DEFAULT_USERNAME_SEND_HOURLY_TOTAL_LIMIT
    )
    if (totalCount > totalLimit) {
      throw new TooManyRequestsException()
    }

    runInBackground(
      async () => {
        const user = await this.getUserCredentialByEmail(email)
        if (user) {
          await this.emailService.sendUsername(user.email, user.username)
        }
      },
      (error) => this.logger.error(error, 'sendUsernameByEmail')
    )

    return { username: USERNAME_SENT_MESSAGE }
  }

  /**
   * 사용자 이름에 해당하는 사용자 정보를 조회합니다.
   *
   * @param {string} username 사용자 이름
   * @returns 조회한 사용자 정보
   */
  async getUserByUsername({ username }: UsernameDto) {
    try {
      const user = await this.prisma.user.findUniqueOrThrow({
        where: {
          username
        },
        select: {
          id: true,
          username: true,
          email: true,
          userProfile: {
            select: {
              realName: true
            }
          }
        }
      })

      this.logger.debug({ userId: user.id }, 'getUserByUsername')
      return user
    } catch (error) {
      if (
        error instanceof PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        throw new EntityNotExistException('User')
      }
      throw error
    }
  }

  /**
   * 사용자의 마지막 로그인 시간을 현재 시점으로 업데이트 합니다.
   *
   * @param {string} username 사용자 이름
   */
  async updateLastLogin(username: string) {
    const user = await this.prisma.user.update({
      where: { username },
      data: { lastLogin: new Date() }
    })
    this.logger.debug(user, 'updateLastLogin')
  }

  /**
   * 회원가입시 이메일 주소가 중복되지 않고/형식이 올바른지 체크하고 인증을 위한 pin번호를 전송합니다.
   *
   * @param {string} email 이메일 주소
   * @param {string} ip 요청자 IP 주소
   * @throws {DuplicateFoundException} 기존에 존재하는 이메일 주소면 예외 발생
   * @throws {TooManyRequestsException} pin 전송 한도를 초과하면 예외 발생
   * @return {Promise<string>} pin번호 전송 성공 메시지
   */
  async sendPinForRegisterNewEmail(
    { email }: UserEmailDto,
    ip: string
  ): Promise<string> {
    if (!email.endsWith('@skku.edu')) {
      this.logger.debug('invalid email domain', { email })
      throw new UnprocessableDataException('Only @skku.edu emails are allowed')
    }

    // Count before the duplicate check so account existence cannot be probed without limit.
    await this.enforcePinSendLimit(email, ip)

    const duplicatedUser = await this.getUserCredentialByEmail(email)
    if (duplicatedUser) {
      this.logger.debug('email duplicated')
      throw new DuplicateFoundException('Email')
    }

    return this.createPinAndSendEmail(email)
  }

  /**
   * 비밀번호 재설정을 위한 pin번호를 사용자 이메일로 전송합니다.
   *
   * @param {string} email 사용자 이메일 주소
   * @param {string} ip 요청자 IP 주소
   * @throws {TooManyRequestsException} pin 전송 한도를 초과하면 예외를 발생시킵니다.
   * @returns {Promise<string>} pin 번호 전송 성공 메시지
   */
  async sendPinForPasswordReset(
    { email }: UserEmailDto,
    ip: string
  ): Promise<string> {
    await this.enforcePinSendLimit(email, ip)

    // Detached so response time does not reveal whether the account exists.
    runInBackground(
      async () => {
        const user = await this.getUserCredentialByEmail(email)
        if (user) {
          await this.createPinAndSendEmail(user.email)
        }
      },
      (error) => this.logger.error(error, 'sendPinForPasswordReset')
    )

    return PIN_SENT_MESSAGE
  }

  private async enforcePinSendLimit(email: string, ip: string) {
    const limits = [
      {
        scope: `pin:cooldown:${ip}`,
        limit: 1,
        windowMs:
          1000 *
          this.getPositiveIntConfig(
            'EMAIL_AUTH_PIN_SEND_COOLDOWN_SECONDS',
            DEFAULT_PIN_SEND_COOLDOWN_SECONDS
          )
      },
      {
        scope: `pin:hour:${ip}`,
        limit: this.getPositiveIntConfig(
          'EMAIL_AUTH_PIN_SEND_HOURLY_LIMIT',
          DEFAULT_PIN_SEND_HOURLY_LIMIT
        ),
        windowMs: HOUR_IN_MS
      },
      {
        scope: `pin:day:${ip}`,
        limit: this.getPositiveIntConfig(
          'EMAIL_AUTH_PIN_SEND_DAILY_LIMIT',
          DEFAULT_PIN_SEND_DAILY_LIMIT
        ),
        windowMs: 24 * HOUR_IN_MS
      },
      // Caps sends per email across all IPs so that using many IPs cannot multiply pin guesses.
      {
        scope: 'pin:day:total',
        limit: this.getPositiveIntConfig(
          'EMAIL_AUTH_PIN_SEND_DAILY_TOTAL_LIMIT',
          DEFAULT_PIN_SEND_DAILY_TOTAL_LIMIT
        ),
        windowMs: 24 * HOUR_IN_MS
      }
    ]

    for (const { scope, limit, windowMs } of limits) {
      const count = await this.increaseCount(
        emailSendCountCacheKey(email, scope),
        windowMs
      )
      if (count > limit) {
        throw new TooManyRequestsException()
      }
    }
  }

  private async increaseCount(key: string, ttl: number): Promise<number> {
    return (await this.evalRedisScript(
      INCREASE_COUNT_SCRIPT,
      [key],
      [String(ttl)]
    )) as number
  }

  private async evalRedisScript(
    script: string,
    keys: string[],
    args: string[]
  ) {
    const store = this.cacheManager.stores[0].store as KeyvRedis<unknown>
    const client = await store.getClient()
    return await client.eval(script, { keys, arguments: args })
  }

  private getPositiveIntConfig(key: string, defaultValue: number): number {
    const value = Number(this.config.get(key))
    return Number.isInteger(value) && value > 0 ? value : defaultValue
  }

  /**
   * 이메일 주소에 해당하는 사용자를 반환합니다.
   *
   * @param {string} email 이메일 주소
   * @returns 조회된 사용자
   */
  async getUserCredentialByEmail(email: string) {
    const user = await this.prisma.user.findUnique({
      where: { email }
    })
    this.logger.debug(user, 'getUserCredentialByEmail')
    return user
  }

  /**
   * pin 번호를 생성해 이메일로 전송하고, 인증을 위해 캐시에 저장합니다.
   *
   * @param {string} email pin 번호를 받을 사용자 이메일 주소
   * @returns {Promise<string>} pin 번호 전송 성공 메시지
   */
  async createPinAndSendEmail(email: string): Promise<string> {
    const pin = this.createPinRandomly(6)

    await this.evalRedisScript(
      SAVE_PIN_SCRIPT,
      [emailAuthenticationPinCacheKey(email)],
      [pin, String(1000 * EMAIL_AUTH_EXPIRE_TIME)]
    )

    await this.emailService.sendEmailAuthenticationPin(email, pin)

    return PIN_SENT_MESSAGE
  }

  /**
   * 랜덤으로 pin 번호를 생성합니다.
   *
   * @param {number} numberOfDigits 생성하려는 pin 번호의 자릿수
   * @returns 입력한 자릿수의 랜덤 pin 번호를 반환합니다.
   */
  createPinRandomly(numberOfDigits: number): string {
    const pin = randomInt(0, Number('1'.padEnd(numberOfDigits + 1, '0')))
      .toString()
      .padStart(numberOfDigits, '0')
    this.logger.debug({ pin }, 'createPinRandomly')
    return pin
  }

  /**
   * 사용자 비밀번호가 올바른 형식인지 체크하고 업데이트합니다.
   *
   * @param {string} newPassword 변경하려는 새로운 비밀번호
   * @param {Request} req 클라이언트 HTTP 요청 객체
   * @throws {UnprocessableDataException} 새로운 비밀번호가 잘못된 형식일 경우 예외를 발생시킵니다.
   * @returns {Promise<string>} 비밀번호 변경이 성공했다는 메시지를 반환합니다.
   */
  async updatePassword(
    { newPassword }: NewPasswordDto,
    req: Request
  ): Promise<string> {
    if (!this.isValidPassword(newPassword)) {
      throw new UnprocessableDataException('Bad password')
    }

    const { email } = await this.verifyJwtFromRequestHeader(req)
    await this.deletePinFromCache(emailAuthenticationPinCacheKey(email))
    await this.updateUserPasswordInPrisma(email, newPassword)

    return 'Password Reset successfully'
  }

  /**
   * 클라이언트 요청 헤더에서 JWT 토큰을 추출해 검증하고, 성공시 pin 인증이 완료되었던 email(payload 객체 내용물)을 반환합니다.
   *
   * @param {Request} req 클라이언트 HTTP 요청 객체
   * @param {JwtVerifyOptions} jwtVerifyOption 추가로 검증할 조건 (없을 경우 빈 객체)
   * @throws {InvalidJwtTokenException} jwt 토큰이 없거나, 만료 되었거나, 서명이 일치하지 않을 경우, 예외를 발생시킵니다.
   * @returns {Promise<EmailAuthJwtObject>} jwt 검증 성공시 payload 객체 내용물 (pin 인증 완료된 이메일 주소)를 반환합니다.
   */
  async verifyJwtFromRequestHeader(
    req: Request,
    jwtVerifyOptions: JwtVerifyOptions = {}
  ): Promise<EmailAuthJwtObject> {
    const token = ExtractJwt.fromHeader('email-auth')(req) ?? ''
    const options = {
      secret: this.config.get('JWT_SECRET'),
      ...jwtVerifyOptions
    }
    try {
      const decodedJwtObject = await this.jwtService.verifyAsync(token, options)
      this.logger.debug(
        {
          token,
          verifyOption: options,
          decodedJwtObject
        },
        'verifyJwtFromRequestHeader - pass'
      )
      return decodedJwtObject
    } catch (error) {
      this.logger.debug(
        {
          token,
          verifyOption: options
        },
        'verifyJwtFromRequestHeader - fail'
      )
      throw new InvalidJwtTokenException(error.message)
    }
  }

  /**
   * DB상에서 변경된 사용자 비밀번호를 암호화하여 업데이트합니다.
   *
   * @param {string} email 사용자 이메일 주소
   * @param {string} newPassword 새로운 비밀번호
   * @returns {Promise<User>} 비밀번호가 업데이트 된 user 객체
   */
  async updateUserPasswordInPrisma(
    email: string,
    newPassword: string
  ): Promise<User> {
    const user = await this.prisma.user.update({
      where: {
        email
      },
      data: {
        password: await hash(newPassword, ARGON2_HASH_OPTION) //암호화
      }
    })
    this.logger.debug(user, 'updateUserPasswordInPrisma')

    return user
  }

  /**
   * 입력한 pin번호를 검증하고 jwt 토큰을 발행합니다.
   *
   * @param {EmailAuthenticationPinDto} input pin번호, 이메일 주소 정보가 포함된 객체
   * @returns {Promise<string>} 발행된 jwt 토큰을 반환합니다.
   */
  async verifyPinAndIssueJwt({
    pin,
    email
  }: EmailAuthenticationPinDto): Promise<string> {
    await this.verifyPin(pin, email)

    const payload: EmailAuthJwtPayload = { email }
    const token = await this.createJwt(payload)

    return token
  }

  /**
   * 사용자가 입력한 pin번호와 캐시에 저장된 pin번호가 일치하는지 검증합니다.
   *
   * @param {string} pin 핀번호
   * @param {string} email 이메일 주소
   * @throws {UnidentifiedException} 입력한 pin번호와 캐시에 저장된 pin번호가 일치하지 않을 경우 예외를 발생시킵니다.
   * @returns {boolean} pin번호가 검증되었음을 의미하는 true를 반환합니다.
   */
  async verifyPin(pin: string, email: string): Promise<boolean> | never {
    const isVerified = await this.evalRedisScript(
      VERIFY_PIN_SCRIPT,
      [emailAuthenticationPinCacheKey(email)],
      [
        pin,
        String(
          this.getPositiveIntConfig(
            'PIN_MAX_ATTEMPTS',
            DEFAULT_PIN_MAX_ATTEMPTS
          )
        )
      ]
    )

    if (isVerified !== 1) {
      this.logger.debug(
        { inputPin: pin },
        'verifyPin - input is different from stored one'
      )
      throw new UnidentifiedException('Pin')
    }
    return true
  }

  /**
   * 캐시 key를 이용해 저장된 pin번호를 삭제합니다.
   *
   * @param {string} key 캐시에 저장된 pin번호를 삭제하기 위한 key값
   */
  async deletePinFromCache(key: string) {
    await this.cacheManager.del(key)
    this.logger.debug({ key }, 'deletePinFromCache')
  }

  /**
   * 사용자 이메일 주소가 담겨있는 payload 객체를 인코딩 및 암호화하여 서명이 생성된 jwt 토큰을 생성합니다.
   *
   * @param {EmailAuthJwtPayload} payload 이메일 주소가 담긴 데이터 객체
   * @returns payload 객체를 인코딩 및 암호화하여 서명이 생성된 jwt 토큰을 생성합니다.
   */
  async createJwt(payload: EmailAuthJwtPayload) {
    const jwt = await this.jwtService.signAsync(payload, {
      expiresIn: EMAIL_AUTH_EXPIRE_TIME
    })
    this.logger.debug({ jwt }, 'createJwt')
    return jwt
  }

  /**
   * 신규 회원가입 시 다양한 조건을 체크하고 통과하면 새로 생성된 user 객체를 반환합니다.
   * (이메일 인증 여부 / 사용자 이름,비밀번호 형식 / 중복된 사용자 이름 여부 체크)
   * @param {Request} req 클라이언트에서 보내는 HTTP 요청 객체
   * @param {SignUpDto} signUpDto 회원가입 정보가 담긴 객체
   * @throws {UnprocessableDataException}
   * 1. 인증되지 않은 이메일로 가입을 시도하면 예외를 발생시킵니다.
   * 2. 성균관대학교 학생이 가입시 학번과 학과가 없으면 예외를 발생시킵니다.
   * 3. 성균관대학교 학생이 가입시 이메일이 '@skku.edu'가 아닌경우 예외를 발생시킵니다.
   * 4. 일반 대학생이 가입시 대학교 이름 정보가 없으면 예외를 발생시킵니다.
   * 5. 올바르지 않은 형식의 사용자 이름으로 가입을 시도하면 예외를 발생시킵니다.
   * 6. 올바르지 않은 형식의 비밀번호로 가입을 시도하면 예외를 발생시킵니다.
   * @throws {DuplicateFoundException} 이미 존재하는 사용자 이름으로 가입을 시도할 경우 예외를 발생시킵니다.
   * @returns 회원가입 성공 시 새로 가입된 user 객체를 반환합니다.
   */
  async signUp(req: Request, signUpDto: SignUpDto) {
    const { email } = await this.verifyJwtFromRequestHeader(req)
    if (email != signUpDto.email) {
      this.logger.debug(
        {
          verifiedEmail: email,
          requestedEmail: signUpDto.email
        },
        'signUp - fail (unauthenticated email)'
      )
      throw new UnprocessableDataException('The email is not authenticated one')
    }

    if (
      signUpDto.jobType === JobType.CollegeStudent &&
      signUpDto.college?.includes('성균관대학교')
    ) {
      if (!signUpDto.studentId || !signUpDto.major) {
        throw new UnprocessableDataException('SKKU without studentId and major')
      }
      if (!email.endsWith('@skku.edu')) {
        throw new UnprocessableDataException('SKKU not using @skku.edu email')
      }
    } else if (signUpDto.jobType === JobType.CollegeStudent) {
      if (!signUpDto.college) {
        throw new UnprocessableDataException(
          'College students without college name'
        )
      }
    }

    const duplicatedUser = await this.prisma.user.findUnique({
      where: {
        username: signUpDto.username
      }
    })
    if (duplicatedUser) {
      this.logger.debug('username duplicated')
      throw new DuplicateFoundException('Username')
    }

    if (!this.isValidUsername(signUpDto.username)) {
      this.logger.debug('signUp - fail (invalid username)')
      throw new UnprocessableDataException('Bad username')
    } else if (!this.isValidPassword(signUpDto.password)) {
      this.logger.debug('signUp - fail (invalid password)')
      throw new UnprocessableDataException('Bad password')
    }

    await this.deletePinFromCache(emailAuthenticationPinCacheKey(email))

    const user: User = await this.createUser(signUpDto)
    const CreateUserProfileData: CreateUserProfileData = {
      userId: user.id,
      realName: signUpDto.realName,
      username: signUpDto.username
    }
    await this.createUserProfile(CreateUserProfileData)

    if (signUpDto.oauthToken) {
      try {
        const { oauthId, provider, ...tokenData } =
          await this.jwtService.verifyAsync<OAuthTokenPayload>(
            signUpDto.oauthToken,
            { secret: this.config.get('JWT_SECRET') }
          )
        await this.createUserOAuth(user.id, provider, oauthId, tokenData)
      } catch (error) {
        this.logger.warn(
          error,
          'signUp - oauthToken verification failed, skipping OAuth link'
        )
      }
    }

    return user
  }

  /**
   * 사용자 이름이 영어 소문자(a~z)/숫자 0~9/3자리 이상 10자리 이하를 만족하는지 체크합니다.
   *
   * @param {string} username 사용자 이름
   * @returns 사용자 이름 체크 후 통과하면 true를 반환합니다.
   */
  isValidUsername(username: string): boolean {
    const validUsername = /^[a-z0-9]{3,10}$/
    if (!validUsername.test(username)) {
      return false
    }
    return true
  }

  /**
   * 입력된 비밀번호가 잘못된 형식인지 검증합니다.
   * (영어 대문자로만 or 영어 소문자로만 or 특수문자 또는 공백으로만 or 길이가 0~7자리)인 비밀번호는 잘못된 형식
   * @param {string} password 비밀번호
   * @returns {boolean} 올바른 형식의 비밀번호일 경우 true를 반환합니다.
   */
  isValidPassword(password: string): boolean {
    const invalidPassword = /^(.{0,7}|[a-z]*|[A-Z]*|[0-9]*|[^a-zA-Z0-9]*)$/
    if (invalidPassword.test(password)) {
      return false
    }
    return true
  }

  /**
   * DB상에 새로 회원가입한 사용자(및 정보)를 추가합니다.
   *
   * @param signUpDto 회원가입 정보 DTO 객체
   * @returns {Promise<User>} 새로 추가된 user 객체를 반환합니다.
   */
  async createUser(signUpDto: SignUpDto): Promise<User> {
    const encryptedPassword = await hash(signUpDto.password, ARGON2_HASH_OPTION) //암호화

    const user = await this.prisma.user.create({
      data: {
        username: signUpDto.username,
        password: encryptedPassword,
        email: signUpDto.email,
        nickname: signUpDto.nickname,
        jobType: signUpDto.jobType,
        studentId: signUpDto.studentId,
        college: signUpDto.college,
        major: signUpDto.major
      }
    })
    this.logger.debug(user, 'createUser')
    return user
  }

  /**
   * 사용자의 소셜 서비스(OAuth) 연동 정보를 DB에 생성합니다.
   *
   * @param {number} userId Codedang 사용자 Id
   * @param {Provider} provider 소셜 플랫폼 종류 (예: kakao, github)
   * @param {string} oauthId 소셜 플랫폼에서 제공하는 사용자 고유 Id
   * @param {OAuthTokenMetadata} [tokenData] 선택적 OAuth 토큰 및 메타데이터
   * @returns {Promise<UserOAuth>} 생성된 소셜 연동 정보 userOAuth 객체를 반환합니다.
   */
  async createUserOAuth(
    userId: number,
    provider: Provider,
    oauthId: string,
    tokenData: OAuthTokenMetadata = {}
  ) {
    const userOAuth = await this.prisma.userOAuth.create({
      data: {
        id: oauthId,
        userId,
        provider,
        ...(tokenData.accessToken !== undefined && {
          accessToken: tokenData.accessToken
        }),
        ...(tokenData.refreshToken !== undefined && {
          refreshToken: tokenData.refreshToken
        }),
        ...(tokenData.idToken !== undefined && { idToken: tokenData.idToken }),
        ...(tokenData.tokenType !== undefined && {
          tokenType: tokenData.tokenType
        }),
        ...(tokenData.scope !== undefined && { scope: tokenData.scope }),
        ...(tokenData.accessTokenExpiresTime !== undefined && {
          accessTokenExpiresTime: tokenData.accessTokenExpiresTime
        }),
        ...(tokenData.refreshTokenExpiresTime !== undefined && {
          refreshTokenExpiresTime: tokenData.refreshTokenExpiresTime
        })
      }
    })
    this.logger.debug(userOAuth, 'createUserOAuth')
    return userOAuth
  }

  /**
   * DB에 새로운 user 프로필을 생성합니다.
   *
   * @param createUserProfileData user 프로필 정보
   * @returns {Promise<UserProfile>} 생성된 user 프로필 객체를 반환합니다.
   */
  async createUserProfile(
    createUserProfileData: CreateUserProfileData
  ): Promise<UserProfile> {
    const userProfile = await this.prisma.userProfile.create({
      data: {
        realName: createUserProfileData.realName,
        profileImageUrl: `https://api.dicebear.com/9.x/notionists/svg?seed=${createUserProfileData.username}`,
        user: {
          connect: { id: createUserProfileData.userId }
        }
      }
    })
    this.logger.debug(userProfile, 'createUserProfile')
    return userProfile
  }

  /**
   * 탈퇴 전 비밀번호를 확인하고 탈퇴하려는 사용자가 그룹의 유일한 리더인지 체크한 후, 탈퇴를 진행합니다.
   *
   * @param {string} username 사용자 이름
   * @param {string} password 비밀번호
   * @throws {UnidentifiedException} 잘못된 비밀번호를 입력했을 경우 예외를 발생시킵니다.
   * @throws {ConflictFoundException} 탈퇴하려는 user가 그룹의 유일한 리더일 경우 예외를 발생시킵니다.
   */
  async deleteUser(username: string, password: string) {
    const user = await this.getUserCredential(username)
    if (!(user && (await this.jwtAuthService.isValidUser(user, password)))) {
      this.logger.debug('user not exist or login fail')
      throw new UnidentifiedException('Password')
    }

    const leadingGroups = await this.prisma.userGroup.findMany({
      where: {
        userId: user.id,
        isGroupLeader: true
      },
      select: {
        groupId: true
      }
    })
    this.logger.debug(
      { leadingGroups, userId: user.id },
      'UserGroups where this user is the group leader'
    )

    if (leadingGroups.length) {
      const ledByOne = (
        await this.prisma.userGroup.groupBy({
          by: ['groupId'],
          where: {
            groupId: {
              in: leadingGroups.map((group) => group.groupId)
            },
            isGroupLeader: true
          },
          // eslint-disable-next-line @typescript-eslint/naming-convention
          _count: {
            userId: true
          }
        })
      ).filter((group) => group._count.userId === 1)
      this.logger.debug(ledByOne, 'Groups where the only leader is you')

      if (ledByOne.length) {
        const groupNames = (
          await this.prisma.group.findMany({
            where: {
              id: {
                in: ledByOne.map((group) => group.groupId)
              }
            },
            select: {
              groupName: true
            }
          })
        )
          .map((group) => group.groupName)
          .join(', ')
        throw new ConflictFoundException(
          `Cannot delete this account since you are the only leader of group ${groupNames}`
        )
      }
    }
    const deletedUser = await this.prisma.user.delete({
      where: {
        username
      }
    })
    this.logger.debug(deletedUser, 'deleted user')
  }

  /**
   * 사용자 이름이 DB에 저장되어 있을 경우 조회합니다.
   *
   * @param {string} username 사용자 이름
   * @throws {EntityNotExistException} 사용자 이름이 DB상에 존재하지 않을 경우, 예외를 발생시킵니다.
   * @returns 사용자 이름을 반환합니다.
   */
  async getUserCredential(username: string) {
    const user = await this.prisma.user.findUnique({
      where: { username }
    })
    if (!user) {
      throw new EntityNotExistException('User')
    }
    this.logger.debug(user, 'getUserCredential')
    return user
  }

  /**
   * 사용자의 프로필 정보를 조회합니다.
   *
   * @param {string} username 사용자 이름
   * @throws {EntityNotExistException} 사용자의 프로필 정보가 DB상에 존재하지 않을 경우, 예외를 발생시킵니다.
   * @returns 사용자의 프로필 정보를 반환합니다.
   */
  async getUserProfile(username: string) {
    const userWithProfile = await this.prisma.user.findUnique({
      where: { username },
      select: {
        username: true,
        role: true,
        email: true,
        nickname: true,
        jobType: true,
        lastLogin: true,
        updateTime: true,
        studentId: true,
        college: true,
        major: true,
        userProfile: {
          select: {
            realName: true,
            profileImageUrl: true
          }
        },
        canCreateContest: true,
        canCreateCourse: true,
        useroauth: {
          select: {
            provider: true
          }
        }
      }
    })
    if (!userWithProfile) {
      throw new EntityNotExistException('User')
    }
    const { useroauth, ...profile } = userWithProfile
    const userProfileWithLinkedProviders = {
      ...profile,
      linkedProviders: useroauth.map(({ provider }) => provider)
    }

    this.logger.debug(userProfileWithLinkedProviders, 'getUserProfile')
    return userProfileWithLinkedProviders
  }

  /**
   * 사용자의 이메일을 업데이트합니다.
   *
   * @param {AuthenticatedRequest} req 인증된 사용자 정보가 포함된 HTTP 요청 객체
   * @param updateUserEmailDto 업데이트 하려는 사용자의 이메일 주소가 담긴 DTO 객체
   * @throws {UnprocessableDataException} 인증되지 않은 이메일로 변경을 시도할 경우 예외를 발생시킵니다.
   * @throws {EntityNotExistException} 사용자가 DB상에 존재하지 않을 경우 예외를 발생시킵니다.
   * @returns 이메일이 업데이트 된 user 객체를 반환합니다.
   */
  async updateUserEmail(
    req: AuthenticatedRequest,
    updateUserEmailDto: UpdateUserEmailDto
  ): Promise<User> {
    const { email } = await this.verifyJwtFromRequestHeader(req)
    if (email != updateUserEmailDto.email) {
      this.logger.debug(
        {
          verifiedEmail: email,
          requestedEmail: updateUserEmailDto.email
        },
        'updateUserEmail - fail (different from the verified email)'
      )
      throw new UnprocessableDataException('The email is not authenticated one')
    }

    await this.deletePinFromCache(emailAuthenticationPinCacheKey(email))

    try {
      const user = await this.prisma.user.update({
        where: { id: req.user.id },
        data: {
          email: updateUserEmailDto.email
        }
      })
      this.logger.debug(user, 'updateUserEmail')
      return user
    } catch (error) {
      if (
        error instanceof PrismaClientKnownRequestError &&
        error.code == 'P2025'
      )
        throw new EntityNotExistException('User')
      throw error
    }
  }

  /**
   * 이미 존재하는 사용자 이름인지 확인합니다.
   *
   * @param {string} usernameDto 사용자 이름
   * @throws {DuplicateFoundException} 이미 중복되는 사용자 이름이 있으면 예외를 발생시킵니다.
   */
  async checkDuplicatedUsername(usernameDto: UsernameDto) {
    const duplicatedUser = await this.prisma.user.findUnique({
      where: {
        username: usernameDto.username
      }
    })

    if (duplicatedUser) {
      this.logger.debug('exception (username duplicated)')
      throw new DuplicateFoundException('User')
    }
  }

  /**
   * 사용자의 정보를 업데이트합니다.
   *
   * @param {AuthenticatedRequest} req 인증된 사용자 정보가 포함된 HTTP 요청 객체
   * @param updateUserDto 업데이트 하려는 사용자의 정보가 담긴 DTO 객체 (password, profileImageUrl, studentId, college, major, realName)
   * @throws {UnprocessableDataException} 현재 비밀번호를 입력하지 않으면 (빈 필드이면) 예외를 발생시킵니다.
   * @throws {EntityNotExistException} 사용자가 DB상에 존재하지 않을 경우 예외를 발생시킵니다.
   * @throws {UnidentifiedException} 잘못된 비밀번호를 입력했을 경우 예외를 발생시킵니다.
   * @throws {UnprocessableDataException} 새로운 비밀번호가 잘못된 형식일 경우 예외를 발생시킵니다.
   * @returns 업데이트 된 user 객체를 반환합니다. (studentId, profileImageUrl, college, major, realName 필드만)
   */
  async updateUser(req: AuthenticatedRequest, updateUserDto: UpdateUserDto) {
    let encryptedNewPassword: string | undefined = undefined

    if (updateUserDto.newPassword) {
      if (!updateUserDto.password) {
        throw new UnprocessableDataException(
          'Current password needed to change password'
        )
      }
      const user = await this.getUserCredential(req.user.username)
      if (!user) {
        throw new EntityNotExistException('User')
      }

      const isValidUser = await this.jwtAuthService.isValidUser(
        user,
        updateUserDto.password
      )
      if (!isValidUser) {
        throw new UnidentifiedException('Current password')
      }

      if (!this.isValidPassword(updateUserDto.newPassword)) {
        throw new UnprocessableDataException('Bad new password')
      }

      encryptedNewPassword = await hash(
        updateUserDto.newPassword,
        ARGON2_HASH_OPTION
      )
    }

    const updateData = {
      password: encryptedNewPassword,
      nickname: updateUserDto.nickname,
      studentId: updateUserDto.studentId,
      college: updateUserDto.college,
      major: updateUserDto.major,
      userProfile: {
        update: {
          realName: updateUserDto.realName,
          profileImageUrl: updateUserDto.profileImageUrl
        }
      }
    }

    return await this.prisma.user.update({
      where: { id: req.user.id },
      data: updateData,
      select: {
        // don't select password for security
        nickname: true,
        studentId: true,
        college: true,
        major: true,
        userProfile: {
          select: {
            realName: true,
            profileImageUrl: true
          }
        }
      }
    })
  }
}
