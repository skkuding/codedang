import { MailerModule } from '@nestjs-modules/mailer'
import { CacheModule } from '@nestjs/cache-manager'
import { Module, type OnApplicationBootstrap } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { APP_FILTER, APP_GUARD, HttpAdapterHost } from '@nestjs/core'
import type { Server } from 'http'
import { OpenTelemetryModule } from 'nestjs-otel'
import { LoggerModule } from 'nestjs-pino'
import {
  GroupMemberGuard,
  JwtAuthGuard,
  JwtAuthModule,
  RolesModule
} from '@libs/auth'
import { CacheConfigService } from '@libs/cache'
import { ClientExceptionFilter } from '@libs/exception'
import { HealthModule } from '@libs/health'
import {
  InstrumentationModule,
  openTelemetryModuleOption
} from '@libs/instrumentation'
import { InternalModule } from '@libs/internal'
import { pinoLoggerModuleOption } from '@libs/logger'
import { PrismaModule } from '@libs/prisma'
import { AnnouncementModule } from './announcement/announcement.module'
import { AppController } from './app.controller'
import { AppService } from './app.service'
import { AssignmentModule } from './assignment/assignment.module'
import { AuthModule } from './auth/auth.module'
import { ContestModule } from './contest/contest.module'
import { EmailModule } from './email/email.module'
import { MailerConfigService } from './email/mailerConfig.service'
import { GroupModule } from './group/group.module'
import { NoticeModule } from './notice/notice.module'
import { NotificationModule } from './notification/notification.module'
import { ProblemModule } from './problem/problem.module'
import { StudyModule } from './study/study.module'
import { SubmissionModule } from './submission/submission.module'
import { UserModule } from './user/user.module'
import { WorkbookModule } from './workbook/workbook.module'

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    CacheModule.registerAsync({
      isGlobal: true,
      useClass: CacheConfigService
    }),
    JwtAuthModule,
    RolesModule,
    MailerModule.forRootAsync({
      useClass: MailerConfigService
    }),
    PrismaModule,
    InternalModule,
    HealthModule,
    AuthModule,
    ContestModule,
    GroupModule,
    NoticeModule,
    ProblemModule,
    SubmissionModule,
    UserModule,
    WorkbookModule,
    EmailModule,
    AnnouncementModule,
    AssignmentModule,
    NotificationModule,
    LoggerModule.forRoot(pinoLoggerModuleOption),
    OpenTelemetryModule.forRoot(openTelemetryModuleOption),
    InstrumentationModule,
    StudyModule
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // APP_GUARD는 등록한 Module과 무관하게 앱 전역에 적용되므로 이곳에서 한 번만 등록합니다.
    // request.user가 필요하므로 JwtAuthGuard 다음에 실행되어야 합니다.
    { provide: APP_GUARD, useClass: GroupMemberGuard },
    { provide: APP_FILTER, useClass: ClientExceptionFilter }
  ]
})
export class AppModule implements OnApplicationBootstrap {
  constructor(private readonly refHost: HttpAdapterHost) {}

  onApplicationBootstrap() {
    // Keep-Alive timeout of reverse proxy must be longer than of the backend
    // Set timeout of Caddy to 60s and of the backend to 61s to avoid timeout error
    // https://adamcrowder.net/posts/node-express-api-and-aws-alb-502/
    const server: Server = this.refHost.httpAdapter.getHttpServer()
    server.keepAliveTimeout = 61 * 1000
    server.headersTimeout = 62 * 1000
  }
}
