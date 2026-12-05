import { HttpModule } from '@nestjs/axios'
import { Module } from '@nestjs/common'
import { AMQPModule } from '@libs/amqp'
import { ProblemModule } from '@client/problem/problem.module'
import { SubmissionFinalizationService } from './submission-finalization.service'
import { SubmissionPublicationService } from './submission-pub.service'
import { SubmissionSubscriptionService } from './submission-sub.service'
import {
  ContestSubmissionController,
  SubmissionController,
  AssignmentSubmissionController
} from './submission.controller'
import { SubmissionService } from './submission.service'

@Module({
  imports: [HttpModule, AMQPModule, ProblemModule],
  controllers: [
    SubmissionController,
    ContestSubmissionController,
    AssignmentSubmissionController
  ],
  providers: [
    SubmissionService,
    SubmissionPublicationService,
    SubmissionSubscriptionService,
    SubmissionFinalizationService
  ]
})
export class SubmissionModule {}
