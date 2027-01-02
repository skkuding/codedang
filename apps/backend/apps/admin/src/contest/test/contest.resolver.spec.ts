import { Test, type TestingModule } from '@nestjs/testing'
import { expect } from 'chai'
import { stub } from 'sinon'
import { RolesService } from '@libs/auth'
import { ProblemLoader } from '@admin/problem/loaders/problem.loader'
import {
  exampleContestProblems,
  problemsWithIsVisible
} from '@admin/problem/mock/mock'
import { ContestProblemService } from '../contest-problem.service'
import { ContestProblemResolver } from '../contest.resolver'

describe('ContestProblemResolver', () => {
  let resolver: ContestProblemResolver

  const problemLoader = {
    load: stub()
  }

  beforeEach(async () => {
    problemLoader.load.reset()

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ContestProblemResolver,
        { provide: ContestProblemService, useValue: {} },
        { provide: ProblemLoader, useValue: problemLoader },
        { provide: RolesService, useValue: {} }
      ]
    }).compile()

    resolver = module.get(ContestProblemResolver)
  })

  describe('getProblem', () => {
    it('should return a problem by problemId', async () => {
      const contestProblem = exampleContestProblems[0]
      const problem = problemsWithIsVisible[0]

      problemLoader.load.resolves(problem)

      const result = await resolver.getProblem(contestProblem)

      expect(result).to.deep.equal(problem)
      expect(problemLoader.load.calledOnceWithExactly(contestProblem.problemId))
        .to.be.true
    })
  })
})
