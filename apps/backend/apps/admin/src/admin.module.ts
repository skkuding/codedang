import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo'
import { BullModule } from '@nestjs/bullmq'
import { CacheModule } from '@nestjs/cache-manager'
import { Module, type OnApplicationBootstrap } from '@nestjs/common'
import { ConditionalModule, ConfigModule, ConfigService } from '@nestjs/config'
import { APP_FILTER, APP_GUARD, HttpAdapterHost } from '@nestjs/core'
import { EventEmitterModule } from '@nestjs/event-emitter'
import { GraphQLModule } from '@nestjs/graphql'
import type { Server } from 'http'
import { OpenTelemetryModule } from 'nestjs-otel'
import { LoggerModule } from 'nestjs-pino'
import {
  AdminGuard,
  JwtAuthGuard,
  JwtAuthModule,
  RolesModule
} from '@libs/auth'
import { CacheConfigService } from '@libs/cache'
import { AdminExceptionFilter, apolloErrorFormatter } from '@libs/exception'
import { HealthModule } from '@libs/health'
import {
  InstrumentationModule,
  openTelemetryModuleOption
} from '@libs/instrumentation'
import { AdminInternalModule } from '@libs/internal'
import { LoggingPlugin, pinoLoggerModuleOption } from '@libs/logger'
import { PrismaModule } from '@libs/prisma'
import { StorageModule } from '@libs/storage'
import { NoticeModule } from '@admin/notice/notice.module'
import { CheckModule } from '../../admin/src/check/check.module'
import { AdminController } from './admin.controller'
import { AdminService } from './admin.service'
import { AnnouncementModule } from './announcement/announcement.module'
import { AssignmentModule } from './assignment/assignment.module'
import { BlueprintAssignmentModule } from './blueprint-assignment/blueprint-assignment.module'
import { BlueprintCourseModule } from './blueprint-course/blueprint-course.module'
import { BlueprintNoticeModule } from './blueprint-notice/blueprint-notice.module'
import { ContestModule } from './contest/contest.module'
import { GroupModule } from './group/group.module'
import { MandeuldangModule } from './mandeuldang/mandeuldang.module'
import { NotificationModule } from './notification/notification.module'
import { ProblemModule } from './problem/problem.module'
import { SubmissionModule } from './submission/submission.module'
import { UserModule } from './user/user.module'
import { WorkbookModule } from './workbook/workbook.module'

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        autoSchemaFile: 'schema.gql',
        sortSchema: true,
        introspection: true,
        includeStacktraceInErrorResponses: false,
        formatError: apolloErrorFormatter,
        playground: configService.get<string>('APP_ENV') !== 'production'
      }),
      inject: [ConfigService]
    }),
    BullModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        connection: {
          host: configService.get<string>('REDIS_HOST'),
          port: configService.get<number>('REDIS_PORT'),
          password: configService.get<string>('REDIS_PASSWORD'),
          db: 1 // use database 1 for BullMQ to avoid conflicts with other Redis clients
        },
        prefix: 'bull'
      }),
      inject: [ConfigService]
    }),
    BullModule.registerQueue({ name: 'notification' }),
    CacheModule.registerAsync({
      isGlobal: true,
      useClass: CacheConfigService
    }),
    JwtAuthModule,
    RolesModule,
    PrismaModule,
    AdminInternalModule,
    HealthModule,
    ContestModule,
    AssignmentModule,
    WorkbookModule,
    ConditionalModule.registerWhen(
      MandeuldangModule,
      (env) => env.MANDEULDANG_ENABLED === 'true'
    ),
    ProblemModule,
    StorageModule,
    GroupModule,
    BlueprintCourseModule,
    BlueprintAssignmentModule,
    BlueprintNoticeModule,
    CheckModule,
    UserModule,
    AnnouncementModule,
    NoticeModule,
    SubmissionModule,
    NotificationModule,
    LoggerModule.forRoot(pinoLoggerModuleOption),
    OpenTelemetryModule.forRoot(openTelemetryModuleOption),
    InstrumentationModule,
    EventEmitterModule.forRoot()
  ],
  controllers: [AdminController],
  providers: [
    AdminService,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: AdminGuard },
    { provide: APP_FILTER, useClass: AdminExceptionFilter },
    LoggingPlugin
  ]
})
export class AdminModule implements OnApplicationBootstrap {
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
