import { Test, type TestingModule } from '@nestjs/testing'
import { expect } from 'chai'
import { stub } from 'sinon'
import { RolesService } from '@libs/auth'
import { ProblemLoader } from '@admin/problem/loaders/problem.loader'
import {
  exampleAssignmentProblems,
  problemsWithIsVisible
} from '@admin/problem/mock/mock'
import { AssignmentProblemResolver } from './assignment-problem.resolver'
import { AssignmentProblemService } from './assignment-problem.service'

describe('AssignmentProblemResolver', () => {
  let resolver: AssignmentProblemResolver

  const problemLoader = {
    load: stub()
  }

  beforeEach(async () => {
    problemLoader.load.reset()

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AssignmentProblemResolver,
        { provide: AssignmentProblemService, useValue: {} },
        { provide: ProblemLoader, useValue: problemLoader },
        { provide: RolesService, useValue: {} }
      ]
    }).compile()

    resolver = module.get(AssignmentProblemResolver)
  })

  describe('getProblem', () => {
    it('should return a problem by problemId', async () => {
      // given
      const assignmentProblem = exampleAssignmentProblems[0]
      const problem = problemsWithIsVisible[0]

      problemLoader.load.resolves(problem)

      // when
      const result = await resolver.getProblem(assignmentProblem)

      // then
      expect(result).to.deep.equal(problem)
      expect(
        problemLoader.load.calledOnceWithExactly(assignmentProblem.problemId)
      ).to.be.true
    })
  })
})
