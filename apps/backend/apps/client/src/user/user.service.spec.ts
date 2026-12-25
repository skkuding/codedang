import { MailerService } from '@nestjs-modules/mailer'
import { CACHE_MANAGER } from '@nestjs/cache-manager'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import { Test, type TestingModule } from '@nestjs/testing'
import { faker } from '@faker-js/faker'
import { Prisma, type User, type UserProfile, Provider } from '@prisma/client'
import { expect } from 'chai'
import { validate } from 'class-validator'
import type { Request } from 'express'
import { Exception } from 'handlebars'
import { ExtractJwt } from 'passport-jwt'
import { stub, spy, fake, type SinonStub, type SinonSpy } from 'sinon'
import { type AuthenticatedRequest, JwtAuthService } from '@libs/auth'
import {
  emailAuthenticationPinCacheKey,
  emailSendCountCacheKey
} from '@libs/cache'
import {
  ConflictFoundException,
  DuplicateFoundException,
  EntityNotExistException,
  InvalidJwtTokenException,
  TooManyRequestsException,
  UnidentifiedException,
  UnprocessableDataException
} from '@libs/exception'
import { PrismaService } from '@libs/prisma'
import { EmailService } from '@client/email/email.service'
import { GroupService } from '@client/group/group.service'
import { UpdateUserDto } from './dto/updateUser.dto'
import { UserService } from './user.service'

const ID = 1
const EMAIL_ADDRESS = 'email@skku.edu'
const PASSWORD_RESET_PIN = 'thisIsPasswordResetPin'
const PASSWORD_RESET_PIN_KEY = emailAuthenticationPinCacheKey(EMAIL_ADDRESS)
const IP = '203.0.113.10'
const emailAuthJwtPayload = {
  email: EMAIL_ADDRESS
}
const requestObject = {} as Request
const authRequestObject = {
  user: {
    id: ID
  }
} as AuthenticatedRequest

const user: User = {
  id: ID,
  username: 'user',
  nickname: 'user',
  password: 'thisIsPassword',
  role: 'User',
  jobType: 'CollegeStudent',
  email: EMAIL_ADDRESS,
  lastLogin: faker.date.past(),
  createTime: faker.date.past(),
  updateTime: faker.date.past(),
  studentId: '2020000000',
  college: null,
  major: null,
  canCreateCourse: false,
  canCreateContest: false
}
const profile: UserProfile = {
  id: ID,
  userId: ID,
  realName: 'real name',
  profileImageUrl: '',
  createTime: faker.date.past(),
  updateTime: faker.date.past()
}
const userProfile = {
  username: user.username,
  role: user.role,
  email: user.email,
  lastLogin: user.lastLogin,
  updateTime: user.updateTime,
  userProfile: {
    realName: profile.realName
  },
  useroauth: [{ provider: Provider.kakao }]
}

const usernameDto = {
  username: 'user'
}

const mailerMock = {
  sendMail: stub()
}
const redisEvalStub = stub()
const cacheMock = {
  get: stub().resolves(PASSWORD_RESET_PIN),
  set: stub(),
  del: stub(),
  stores: [{ store: { getClient: async () => ({ eval: redisEvalStub }) } }]
}
const db = {
  user: {
    create: stub().resolves(user),
    findUnique: stub(),
    findUniqueOrThrow: stub(),
    update: stub().resolves(user),
    delete: stub()
  },
  userProfile: {
    create: stub(),
    findUnique: stub(),
    findUniqueOrThrow: stub(),
    update: stub().resolves({ ...profile, realName: 'new name' })
  },
  userGroup: {
    create: stub(),
    findMany: stub(),
    groupBy: stub()
  },
  group: {
    findMany: stub()
  },
  userOAuth: {
    create: stub()
  }
}

describe('UserService', () => {
  let service: UserService
  let emailService: EmailService
  let jwtService: JwtService
  let jwtAuthService: JwtAuthService
  let configService: ConfigService

  beforeEach(async () => {
    redisEvalStub.reset()
    redisEvalStub.resolves(1)

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        EmailService,
        GroupService,
        JwtService,
        JwtAuthService,
        ConfigService,
        { provide: PrismaService, useValue: db },
        { provide: CACHE_MANAGER, useValue: cacheMock },
        { provide: MailerService, useValue: mailerMock }
      ]
    }).compile()

    service = module.get<UserService>(UserService)
    emailService = module.get<EmailService>(EmailService)
    jwtService = module.get<JwtService>(JwtService)
    jwtAuthService = module.get<JwtAuthService>(JwtAuthService)
    configService = module.get<ConfigService>(ConfigService)
  })

  it('should be defined', () => {
    expect(service).to.be.ok
  })

  describe('getUsernameByEmail', () => {
    const { email, username } = user
    it('return username', async () => {
      db.user.findUniqueOrThrow.resolves({ username })

      expect(await service.getUsernameByEmail({ email })).to.be.deep.equal({
        username
      })
    })

    it('should not return username', async () => {
      db.user.findUniqueOrThrow.throws(new EntityNotExistException('user'))

      await expect(service.getUsernameByEmail({ email })).to.be.rejectedWith(
        EntityNotExistException
      )
    })
  })

  describe('sendUsernameByEmail', () => {
    const response = { username: 'sent to your email if registered' }
    let sendUsernameSpy: SinonStub
    beforeEach(() => {
      sendUsernameSpy = stub(emailService, 'sendUsername').resolves()
    })

    it('send username to the registered email', async () => {
      db.user.findUnique.resolves(user)

      expect(
        await service.sendUsernameByEmail(emailAuthJwtPayload, IP)
      ).to.be.deep.equal(response)
      await new Promise(setImmediate)
      expect(sendUsernameSpy.calledOnceWith(user.email, user.username)).to.be
        .true
    })

    it('respond the same without sending email if not registered', async () => {
      db.user.findUnique.resolves(null)

      expect(
        await service.sendUsernameByEmail(emailAuthJwtPayload, IP)
      ).to.be.deep.equal(response)
      await new Promise(setImmediate)
      expect(sendUsernameSpy.called).to.be.false
    })

    it('should throw TooManyRequestsException without sending email if limit exceeded', async () => {
      db.user.findUnique.resetHistory()
      redisEvalStub.resolves(4)

      await expect(
        service.sendUsernameByEmail(emailAuthJwtPayload, IP)
      ).to.be.rejectedWith(TooManyRequestsException)
      await new Promise(setImmediate)
      expect(db.user.findUnique.called).to.be.false
      expect(sendUsernameSpy.called).to.be.false
    })

    it('should count username emails per email and requester IP, then per email in total', async () => {
      db.user.findUnique.resolves(user)

      await service.sendUsernameByEmail(emailAuthJwtPayload, IP)

      const keys = redisEvalStub.getCalls().map((call) => call.args[1].keys[0])
      expect(keys).to.deep.equal([
        emailSendCountCacheKey(EMAIL_ADDRESS, `username:hour:${IP}`),
        emailSendCountCacheKey(EMAIL_ADDRESS, 'username:hour:total')
      ])
    })

    it('should not count the total limit when the requester IP is limited', async () => {
      redisEvalStub.resolves(4)

      await expect(
        service.sendUsernameByEmail(emailAuthJwtPayload, IP)
      ).to.be.rejectedWith(TooManyRequestsException)
      expect(redisEvalStub.calledOnce).to.be.true
    })

    it('should reject when the total limit across IPs is exceeded', async () => {
      db.user.findUnique.resetHistory()
      redisEvalStub.onCall(1).resolves(11)

      await expect(
        service.sendUsernameByEmail(emailAuthJwtPayload, IP)
      ).to.be.rejectedWith(TooManyRequestsException)
      await new Promise(setImmediate)
      expect(db.user.findUnique.called).to.be.false
      expect(sendUsernameSpy.called).to.be.false
    })
  })

  describe('getUserByUsername', () => {
    const result = {
      id: user.id,
      username: user.username,
      email: user.email,
      userProfile: {
        realName: profile.realName
      }
    }

    it('return user information', async () => {
      db.user.findUniqueOrThrow.resolves(result)

      expect(await service.getUserByUsername(usernameDto)).to.be.deep.equal(
        result
      )
      expect(
        db.user.findUniqueOrThrow.calledWith({
          where: {
            username: usernameDto.username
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
      ).to.be.true
    })

    it('should not return user information', async () => {
      db.user.findUniqueOrThrow.throws(
        new Prisma.PrismaClientKnownRequestError('User not found', {
          code: 'P2025',
          clientVersion: Prisma.prismaVersion.client
        })
      )

      await expect(service.getUserByUsername(usernameDto)).to.be.rejectedWith(
        EntityNotExistException,
        'User does not exist'
      )
    })
  })

  describe('sendPinForRegisterNewEmail', () => {
    let createPinAndSendEmailSpy: SinonStub
    beforeEach(() => {
      createPinAndSendEmailSpy = stub(service, 'createPinAndSendEmail')
    })

    it('create pin and send email', async () => {
      db.user.findUnique.resolves(null)

      await service.sendPinForRegisterNewEmail(emailAuthJwtPayload, IP)
      expect(createPinAndSendEmailSpy.calledOnce).to.be.true
    })

    it('should not create pin and send email if duplicated user found', async () => {
      db.user.findUnique.resolves(user)

      await expect(
        service.sendPinForRegisterNewEmail(emailAuthJwtPayload, IP)
      ).to.be.rejectedWith(DuplicateFoundException)
      expect(createPinAndSendEmailSpy.called).to.be.false
    })
  })

  describe('sendPinForPasswordReset', () => {
    let createPinAndSendEmailSpy: SinonStub
    beforeEach(() => {
      createPinAndSendEmailSpy = stub(service, 'createPinAndSendEmail')
    })

    it('create pin and send email', async () => {
      db.user.findUnique.resolves(user)

      await service.sendPinForPasswordReset(emailAuthJwtPayload, IP)
      await new Promise(setImmediate)
      expect(createPinAndSendEmailSpy.calledOnce).to.be.true
    })

    it('respond the same without sending email if not registered', async () => {
      db.user.findUnique.resolves(null)

      expect(
        await service.sendPinForPasswordReset(emailAuthJwtPayload, IP)
      ).to.equal('Email authentication pin is sent to your email address')
      await new Promise(setImmediate)
      expect(createPinAndSendEmailSpy.called).to.be.false
    })

    it('should not look up user if limit exceeded', async () => {
      db.user.findUnique.resetHistory()
      redisEvalStub.resolves(2)

      await expect(
        service.sendPinForPasswordReset(emailAuthJwtPayload, IP)
      ).to.be.rejectedWith(TooManyRequestsException)
      await new Promise(setImmediate)
      expect(db.user.findUnique.called).to.be.false
      expect(createPinAndSendEmailSpy.called).to.be.false
    })

    it('should count sends per email and requester IP, then per email in total', async () => {
      db.user.findUnique.resolves(user)

      await service.sendPinForPasswordReset(emailAuthJwtPayload, IP)

      const keys = redisEvalStub.getCalls().map((call) => call.args[1].keys[0])
      expect(keys).to.deep.equal([
        emailSendCountCacheKey(EMAIL_ADDRESS, `pin:cooldown:${IP}`),
        emailSendCountCacheKey(EMAIL_ADDRESS, `pin:hour:${IP}`),
        emailSendCountCacheKey(EMAIL_ADDRESS, `pin:day:${IP}`),
        emailSendCountCacheKey(EMAIL_ADDRESS, 'pin:day:total')
      ])
    })

    it('should not count the total limit when the requester IP is limited', async () => {
      redisEvalStub.resolves(2)

      await expect(
        service.sendPinForPasswordReset(emailAuthJwtPayload, IP)
      ).to.be.rejectedWith(TooManyRequestsException)
      expect(redisEvalStub.calledOnce).to.be.true
    })

    it('should reject when the total limit across IPs is exceeded', async () => {
      db.user.findUnique.resetHistory()
      redisEvalStub.onCall(3).resolves(31)

      await expect(
        service.sendPinForPasswordReset(emailAuthJwtPayload, IP)
      ).to.be.rejectedWith(TooManyRequestsException)
      await new Promise(setImmediate)
      expect(db.user.findUnique.called).to.be.false
    })

    it('should not reject if sending email fails', async () => {
      db.user.findUnique.resolves(user)
      createPinAndSendEmailSpy.rejects(new Error('smtp error'))

      expect(
        await service.sendPinForPasswordReset(emailAuthJwtPayload, IP)
      ).to.equal('Email authentication pin is sent to your email address')
      await new Promise(setImmediate)
    })
  })

  describe('createPinAndSendEmail', () => {
    let createPinRandomlySpy: SinonSpy
    let sendEmailAuthenticationPinSpy: SinonStub
    beforeEach(() => {
      createPinRandomlySpy = spy(service, 'createPinRandomly')
      sendEmailAuthenticationPinSpy = stub(
        emailService,
        'sendEmailAuthenticationPin'
      )
    })

    it('create pin and send email', async () => {
      const ret = await service.createPinAndSendEmail(EMAIL_ADDRESS)
      expect(ret).equal(
        'Email authentication pin is sent to your email address'
      )
      expect(createPinRandomlySpy.called).to.be.true
      expect(sendEmailAuthenticationPinSpy.called).to.be.true
    })

    it('save pin before sending email', async () => {
      await service.createPinAndSendEmail(EMAIL_ADDRESS)

      const { keys, arguments: args } = redisEvalStub.firstCall.args[1]
      expect(keys).to.deep.equal([PASSWORD_RESET_PIN_KEY])
      expect(args[0]).to.equal(sendEmailAuthenticationPinSpy.firstCall.args[1])
      expect(redisEvalStub.calledBefore(sendEmailAuthenticationPinSpy)).to.be
        .true
    })
  })

  describe('updatePassword', () => {
    let verifyJwtFromRequestHeaderSpy: SinonStub
    let updateUserPasswordInPrismaSpy: SinonSpy
    let deletePinFromCacheSpy: SinonStub
    beforeEach(() => {
      verifyJwtFromRequestHeaderSpy = stub(
        service,
        'verifyJwtFromRequestHeader'
      ).resolves({
        email: EMAIL_ADDRESS,
        iat: 0,
        exp: 0,
        iss: ''
      })
      deletePinFromCacheSpy = stub(service, 'deletePinFromCache')
      updateUserPasswordInPrismaSpy = spy(service, 'updateUserPasswordInPrisma')
    })

    it('update valid password', async () => {
      const ret = await service.updatePassword(
        { newPassword: 'thisIsNewPassword' },
        requestObject
      )
      expect(ret).to.equal('Password Reset successfully')
      expect(verifyJwtFromRequestHeaderSpy.calledOnce).to.be.true
      expect(updateUserPasswordInPrismaSpy.calledOnce).to.be.true
    })

    it('should not update invalid password', async () => {
      await expect(
        service.updatePassword(
          { newPassword: 'invalidpassword' },
          requestObject
        )
      ).to.be.rejectedWith(UnprocessableDataException)
      expect(verifyJwtFromRequestHeaderSpy.called).to.be.false
      expect(updateUserPasswordInPrismaSpy.called).to.be.false
    })

    it('should delete pin', async () => {
      await service.updatePassword(
        { newPassword: 'thisIsNewPassword' },
        requestObject
      )
      expect(deletePinFromCacheSpy.calledOnce).to.be.true
      expect(deletePinFromCacheSpy.firstCall.firstArg).to.be.equal(
        PASSWORD_RESET_PIN_KEY
      )
    })
  })

  describe('verifyJwtFromRequestHeader', () => {
    beforeEach(() => {
      ExtractJwt.fromHeader = fake.returns(() => {
        return ''
      })
    })

    it('parse email address from request header', async () => {
      jwtService.verifyAsync = stub().resolves(emailAuthJwtPayload)

      const ret = await service.verifyJwtFromRequestHeader(requestObject)
      expect(ret).to.deep.equal(emailAuthJwtPayload)
    })

    it('throw exception if token is invalid', async () => {
      jwtService.verifyAsync = stub().rejects(
        new Exception('verification failed')
      )

      await expect(
        service.verifyJwtFromRequestHeader(requestObject)
      ).to.be.rejectedWith(InvalidJwtTokenException)
    })
  })

  describe('updateUserPasswordInPrisma', () => {
    it('update user password', async () => {
      db.user.update.resolves(user)

      const ret = await service.updateUserPasswordInPrisma(
        EMAIL_ADDRESS,
        'thisIsNewPassword'
      )
      expect(ret).to.equal(user)
    })
  })

  describe('verifyPinAndIssueJwt', () => {
    beforeEach(() => {
      jwtService.signAsync = stub().resolves('token')
    })

    it('should pass verification with valid pin', async () => {
      const ret = await service.verifyPinAndIssueJwt({
        pin: PASSWORD_RESET_PIN,
        email: EMAIL_ADDRESS
      })
      expect(ret).to.equal('token')
    })

    it('should fail verification with invalid pin', async () => {
      redisEvalStub.resolves(0)

      await expect(
        service.verifyPinAndIssueJwt({
          pin: PASSWORD_RESET_PIN,
          email: EMAIL_ADDRESS
        })
      ).to.be.rejectedWith(UnidentifiedException)
    })

    it('should not include input pin in the error message', async () => {
      redisEvalStub.resolves(0)

      await expect(
        service.verifyPinAndIssueJwt({
          pin: 'wrongPin',
          email: EMAIL_ADDRESS
        })
      ).to.be.rejectedWith('Incorrect Pin')
    })

    it('should verify pin with the default max attempts', async () => {
      await service.verifyPinAndIssueJwt({
        pin: PASSWORD_RESET_PIN,
        email: EMAIL_ADDRESS
      })

      const { keys, arguments: args } = redisEvalStub.firstCall.args[1]
      expect(keys).to.deep.equal([PASSWORD_RESET_PIN_KEY])
      expect(args).to.deep.equal([PASSWORD_RESET_PIN, '3'])
    })

    it('should use PIN_MAX_ATTEMPTS from config', async () => {
      ;(stub(configService, 'get') as SinonStub)
        .withArgs('PIN_MAX_ATTEMPTS')
        .returns('5')

      await service.verifyPinAndIssueJwt({
        pin: PASSWORD_RESET_PIN,
        email: EMAIL_ADDRESS
      })

      expect(redisEvalStub.firstCall.args[1].arguments[1]).to.equal('5')
    })

    it('should fall back to the default for invalid PIN_MAX_ATTEMPTS', async () => {
      ;(stub(configService, 'get') as SinonStub)
        .withArgs('PIN_MAX_ATTEMPTS')
        .returns('0')

      await service.verifyPinAndIssueJwt({
        pin: PASSWORD_RESET_PIN,
        email: EMAIL_ADDRESS
      })

      expect(redisEvalStub.firstCall.args[1].arguments[1]).to.equal('3')
    })
  })

  describe('deletePinFromCache', () => {
    beforeEach(() => {
      cacheMock.del.resetHistory()
    })

    it('delete pin from cache', async () => {
      await service.deletePinFromCache(PASSWORD_RESET_PIN_KEY)
      expect(cacheMock.del.calledOnce).to.be.true
      expect(cacheMock.del.firstCall.firstArg).to.equal(PASSWORD_RESET_PIN_KEY)
    })
  })

  describe('createJwt', () => {
    it('call create jwt using JwtService', async () => {
      const signAsyncSpy = stub(jwtService, 'signAsync')
      await service.createJwt(emailAuthJwtPayload)
      expect(signAsyncSpy.calledOnce).true
    })
  })

  describe('signUp', () => {
    const signUpDto = {
      username: user.username,
      password: user.password,
      email: user.email,
      realName: profile.realName,
      nickname: user.nickname,
      jobType: user.jobType,
      college: 'test'
    }

    let createUserSpy: SinonSpy
    let createUserProfileSpy: SinonSpy
    let deletePinFromCacheSpy: SinonSpy
    beforeEach(() => {
      service.verifyJwtFromRequestHeader = fake.resolves({
        email: EMAIL_ADDRESS,
        iat: 0,
        exp: 0,
        iss: ''
      })
      createUserSpy = spy(service, 'createUser')
      createUserProfileSpy = spy(service, 'createUserProfile')
      deletePinFromCacheSpy = stub(service, 'deletePinFromCache')

      db.user.findUniqueOrThrow.resolves({ username: signUpDto.username })
    })

    after(() => {
      db.user.findUnique = stub()
      db.user.findUniqueOrThrow = stub()
    })

    it('carry sign up process', async () => {
      db.user.findUnique.resolves(null)

      const ret = await service.signUp(authRequestObject, signUpDto)
      expect(ret).to.deep.equal(user)
      expect(createUserSpy.calledOnce).to.be.true
      expect(createUserProfileSpy.calledOnce).to.be.true
    })

    it('should delete pin', async () => {
      await service.signUp(authRequestObject, signUpDto)
      expect(deletePinFromCacheSpy.calledOnce).to.be.true
      expect(deletePinFromCacheSpy.firstCall.firstArg).to.be.equal(
        PASSWORD_RESET_PIN_KEY
      )
    })

    it('should not sign up non-authenticated user', async () => {
      service.verifyJwtFromRequestHeader = fake.rejects(
        new InvalidJwtTokenException('veryfication failed')
      )

      await expect(
        service.signUp(authRequestObject, signUpDto)
      ).to.be.rejectedWith(InvalidJwtTokenException)
      expect(createUserSpy.calledOnce).to.be.false
    })

    it('should not sign up with non-authenticated email', async () => {
      await expect(
        service.signUp(authRequestObject, {
          ...signUpDto,
          email: 'else@email.com',
          college: '',
          major: '',
          studentId: ''
        })
      ).to.be.rejectedWith(UnprocessableDataException)
      expect(createUserSpy.calledOnce).to.be.false
    })

    it('should not sign up with existing username', async () => {
      db.user.findUnique.resolves(user)

      await expect(
        service.signUp(authRequestObject, signUpDto)
      ).to.be.rejectedWith(DuplicateFoundException)
      expect(createUserSpy.calledOnce).to.be.false
    })

    it('should not sign up with bad username', async () => {
      db.user.findUnique.resolves(null)
      signUpDto.username = 'bad_username'

      await expect(
        service.signUp(authRequestObject, signUpDto)
      ).to.be.rejectedWith(UnprocessableDataException)
      expect(createUserSpy.calledOnce).to.be.false
    })

    it('should not sign up with bad password', async () => {
      db.user.findUnique.resolves(null)
      signUpDto.username = 'badpassword'

      await expect(
        service.signUp(authRequestObject, signUpDto)
      ).to.be.rejectedWith(UnprocessableDataException)
      expect(createUserSpy.calledOnce).to.be.false
    })

    it('should pass OAuth token metadata to createUserOAuth when oauthToken is provided', async () => {
      const validDto = {
        ...signUpDto,
        username: user.username,
        oauthToken: 'signed-oauth-token'
      }
      const expiresAt = new Date('2027-01-01T00:00:00.000Z')
      const tokenData = {
        accessToken: 'oauth-access-token',
        refreshToken: null,
        scope: 'profile email',
        accessTokenExpiresTime: expiresAt
      }
      db.user.findUnique.resolves(null)
      const verifyAsyncStub = stub(
        service['jwtService'],
        'verifyAsync'
      ).resolves({
        oauthId: 'kakao-123',
        provider: Provider.kakao,
        ...tokenData
      })
      const createUserOAuthStub = stub(service, 'createUserOAuth').resolves({
        id: 'kakao-123',
        userId: user.id,
        provider: Provider.kakao,
        ...tokenData
      })

      await service.signUp(authRequestObject, validDto)

      expect(verifyAsyncStub.calledOnce).to.be.true
      expect(
        createUserOAuthStub.calledOnceWithExactly(
          user.id,
          Provider.kakao,
          'kakao-123',
          tokenData
        )
      ).to.be.true
    })
  })

  describe('createUserOAuth', () => {
    beforeEach(() => {
      db.userOAuth.create.resetHistory()
    })

    it('creates userOAuth with only required fields when tokenData is omitted', async () => {
      db.userOAuth.create.resolves({
        id: 'oauth-1',
        userId: user.id,
        provider: Provider.github
      })

      await service.createUserOAuth(user.id, Provider.github, 'oauth-1')

      expect(db.userOAuth.create.calledOnce).to.be.true
      expect(db.userOAuth.create.firstCall.args[0]).to.deep.equal({
        data: {
          id: 'oauth-1',
          userId: user.id,
          provider: Provider.github
        }
      })
    })

    it('persists provided token metadata including null values and omits undefined fields', async () => {
      const accessTokenExpiresTime = new Date('2027-01-01T00:00:00.000Z')
      const refreshTokenExpiresTime = new Date('2027-02-01T00:00:00.000Z')
      db.userOAuth.create.resolves({
        id: 'oauth-2',
        userId: user.id,
        provider: Provider.kakao
      })

      await service.createUserOAuth(user.id, Provider.kakao, 'oauth-2', {
        accessToken: 'acc',
        refreshToken: null,
        idToken: undefined,
        tokenType: 'bearer',
        scope: 'profile',
        accessTokenExpiresTime,
        refreshTokenExpiresTime
      })

      expect(db.userOAuth.create.firstCall.args[0]).to.deep.equal({
        data: {
          id: 'oauth-2',
          userId: user.id,
          provider: Provider.kakao,
          accessToken: 'acc',
          refreshToken: null,
          tokenType: 'bearer',
          scope: 'profile',
          accessTokenExpiresTime,
          refreshTokenExpiresTime
        }
      })
    })
  })

  describe('deleteUser', () => {
    let isValidUserSpy: SinonStub
    beforeEach(() => {
      db.user.delete.resetHistory()
    })

    it('should delete user', async () => {
      isValidUserSpy = stub(jwtAuthService, 'isValidUser').resolves(true)
      db.user.findUnique.resolves(user)
      db.userGroup.findMany.resolves([{ groupId: 2 }])
      // eslint-disable-next-line @typescript-eslint/naming-convention
      db.userGroup.groupBy.resolves([{ _count: { userId: 5 }, groupId: 2 }])

      await service.deleteUser(user.username, user.password)
      expect(isValidUserSpy.calledOnce).to.be.true
      expect(db.user.delete.calledOnce).to.be.true
    })

    it('should not delete non-validated user', async () => {
      isValidUserSpy = stub(jwtAuthService, 'isValidUser').resolves(false)

      await expect(
        service.deleteUser(user.username, 'differentPassword')
      ).to.be.rejectedWith(UnidentifiedException)
      expect(isValidUserSpy.calledOnce).to.be.true
      expect(db.user.delete.calledOnce).to.be.false
    })

    it('should not delete only group leader', async () => {
      isValidUserSpy = stub(jwtAuthService, 'isValidUser').resolves(true)
      db.user.findUnique.resolves(user)
      db.userGroup.findMany.resolves([{ groupId: 2 }])
      // eslint-disable-next-line @typescript-eslint/naming-convention
      db.userGroup.groupBy.resolves([{ _count: { userId: 1 }, groupId: 2 }])
      db.group.findMany.resolves([{ groupName: 'ants' }])

      await expect(
        service.deleteUser(user.username, user.password)
      ).to.be.rejectedWith(ConflictFoundException)
      expect(isValidUserSpy.calledOnce).to.be.true
      expect(db.user.delete.calledOnce).to.be.false
    })
  })

  describe('getUserProfile', () => {
    it('get user profile', async () => {
      db.user.findUnique.resolves(userProfile)
      const ret = await service.getUserProfile(user.username)
      const { useroauth, ...rest } = userProfile
      expect(ret).to.deep.equal({
        ...rest,
        linkedProviders: useroauth.map(({ provider }) => provider)
      })
    })

    it('should not get user profile', async () => {
      db.user.findUnique.resolves(null)
      await expect(service.getUserProfile(user.username)).to.be.rejectedWith(
        EntityNotExistException
      )
    })
  })

  describe('updateUserEmail', () => {
    let deletePinFromCacheSpy: SinonSpy
    beforeEach(() => {
      service.verifyJwtFromRequestHeader = fake.resolves({
        email: 'new@email.com',
        iat: 0,
        exp: 0,
        iss: ''
      })
      deletePinFromCacheSpy = stub(service, 'deletePinFromCache')
    })

    it('update user email', async () => {
      db.user.findUnique.resolves(user)
      db.user.update.resolves({ ...user, email: 'new@email.com' })

      const ret = await service.updateUserEmail(authRequestObject, {
        email: 'new@email.com'
      })
      expect(ret).to.deep.equal({ ...user, email: 'new@email.com' })
    })

    it('should delete pin', async () => {
      await service.updateUserEmail(authRequestObject, {
        email: 'new@email.com'
      })
      expect(deletePinFromCacheSpy.calledOnce).to.be.true
      expect(deletePinFromCacheSpy.firstCall.firstArg).to.be.equal(
        emailAuthenticationPinCacheKey('new@email.com')
      )
    })

    it('should not update non authenticated user', async () => {
      service.verifyJwtFromRequestHeader = fake.rejects(
        new InvalidJwtTokenException('veryfication failed')
      )

      await expect(
        service.updateUserEmail(authRequestObject, { email: 'new@email.com' })
      ).to.be.rejectedWith(InvalidJwtTokenException)
    })

    it('should not update non-authenticated email', async () => {
      await expect(
        service.updateUserEmail(authRequestObject, { email: 'else@email.com' })
      ).to.be.rejectedWith(UnprocessableDataException)
    })

    it('should not update not existing user email', async () => {
      db.user.update.rejects(
        new Prisma.PrismaClientKnownRequestError('email', {
          code: 'P2025',
          clientVersion: '5.1.1'
        })
      )

      await expect(
        service.updateUserEmail(authRequestObject, { email: 'new@email.com' })
      ).to.be.rejectedWith(EntityNotExistException)
    })
  })

  describe('updateUser', () => {
    beforeEach(() => {
      db.user.update.resetHistory()
      db.user.update.resolves(user)
    })

    it('should not update studentId', async () => {
      const updateUserDto = {
        realName: 'new name',
        college: 'new college',
        major: 'new major',
        studentId: '2026123456'
      }

      await service.updateUser(
        authRequestObject,
        updateUserDto as unknown as UpdateUserDto
      )

      expect(db.user.update.calledOnce).to.be.true
      expect(db.user.update.firstCall.firstArg).to.deep.equal({
        where: { id: ID },
        data: {
          password: undefined,
          nickname: undefined,
          college: updateUserDto.college,
          major: updateUserDto.major,
          userProfile: {
            update: {
              realName: updateUserDto.realName,
              profileImageUrl: undefined
            }
          }
        },
        select: {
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
    })
  })

  describe('checkDuplicatedUsername', () => {
    it('username not duplicated', async () => {
      db.user.findUnique.resolves(null)

      await expect(
        service.checkDuplicatedUsername(usernameDto)
      ).to.not.be.rejectedWith(DuplicateFoundException)
    })

    it('should throw error when username duplicated', async () => {
      db.user.findUnique.resolves(user)

      await expect(
        service.checkDuplicatedUsername(usernameDto)
      ).to.be.rejectedWith(DuplicateFoundException)
    })
  })
})

describe('UpdateUserDto', () => {
  it('should reject studentId updates', async () => {
    const dto = Object.assign(new UpdateUserDto(), {
      studentId: '2026123456'
    })

    const errors = await validate(dto)

    expect(errors).to.have.lengthOf(1)
    expect(errors[0].property).to.equal('studentId')
    expect(errors[0].constraints?.isEmpty).to.equal(
      'studentId cannot be updated'
    )
  })
})
