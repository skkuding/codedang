import { Module } from '@nestjs/common'
import { AssignmentModule } from '@client/assignment/assignment.module'
import { ContestModule } from '@client/contest/contest.module'
import { WorkbookModule } from '@client/workbook/workbook.module'
import {
  ContestProblemController,
  AssignmentProblemController,
  ProblemController
} from './problem.controller'
import {
  ContestProblemService,
  AssignmentProblemService,
  ProblemService,
  WorkbookProblemService
} from './problem.service'

@Module({
  imports: [ContestModule, AssignmentModule, WorkbookModule],
  controllers: [
    ProblemController,
    ContestProblemController,
    AssignmentProblemController
  ],
  providers: [
    ProblemService,
    ContestProblemService,
    AssignmentProblemService,
    WorkbookProblemService
  ]
})
export class ProblemModule {}
