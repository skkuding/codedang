import { Test, type TestingModule } from '@nestjs/testing'
import { expect } from 'chai'
import { stub } from 'sinon'
import { RolesService } from '@libs/auth'
import { ProblemLoader } from '@admin/problem/loaders/problem.loader'
import {
  exampleWorkbookProblems,
  problemsWithIsVisible
} from '@admin/problem/mock/mock'
import { WorkbookProblemResolver } from './workbook-problem.resolver'
import { WorkbookProblemService } from './workbook-problem.service'

describe('WorkbookProblemResolver', () => {
  let resolver: WorkbookProblemResolver

  const problemLoader = {
    load: stub()
  }

  beforeEach(async () => {
    problemLoader.load.reset()

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WorkbookProblemResolver,
        { provide: WorkbookProblemService, useValue: {} },
        { provide: ProblemLoader, useValue: problemLoader },
        { provide: RolesService, useValue: {} }
      ]
    }).compile()

    resolver = module.get(WorkbookProblemResolver)
  })

  describe('getProblem', () => {
    it('should return a problem by problemId', async () => {
      // given
      const workbookProblem = exampleWorkbookProblems[0]
      const problem = problemsWithIsVisible[0]

      problemLoader.load.resolves(problem)

      // when
      const result = await resolver.getProblem(workbookProblem)

      // then
      expect(result).to.deep.equal(problem)
      expect(
        problemLoader.load.calledOnceWithExactly(workbookProblem.problemId)
      ).to.be.true
    })
  })
})
