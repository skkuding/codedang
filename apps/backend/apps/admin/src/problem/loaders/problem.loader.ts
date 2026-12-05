import { Injectable, Scope } from '@nestjs/common'
import { EntityNotExistException } from '@libs/exception'
import type { ProblemWithIsVisible } from '../model/problem.output'
import { ProblemService } from '../services/problem.service'

// eslint-disable-next-line @typescript-eslint/no-require-imports
import DataLoader = require('dataloader')

@Injectable({ scope: Scope.REQUEST })
export class ProblemLoader extends DataLoader<number, ProblemWithIsVisible> {
  constructor(problemService: ProblemService) {
    super(async (ids) => {
      const problems = await problemService.getProblemsByIds(ids)

      const problemMap = new Map(
        problems.map((problem) => [problem.id, problem])
      )

      return ids.map(
        (id) => problemMap.get(id) ?? new EntityNotExistException('Problem')
      )
    })
  }
}
