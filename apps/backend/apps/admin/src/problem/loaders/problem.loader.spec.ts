import { Test, type TestingModule } from '@nestjs/testing'
import { expect } from 'chai'
import { stub } from 'sinon'
import { problemsWithIsVisible } from '../mock/mock'
import { ProblemService } from '../services/problem.service'
import { ProblemLoader } from './problem.loader'

describe('ProblemLoader', () => {
  let loader: ProblemLoader

  const problemService = {
    getProblemsByIds: stub()
  }

  beforeEach(async () => {
    problemService.getProblemsByIds.reset()
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProblemLoader,
        { provide: ProblemService, useValue: problemService }
      ]
    }).compile()

    loader = await module.resolve<ProblemLoader>(ProblemLoader)
  })

  describe('load', () => {
    it('should batch multiple problem requests', async () => {
      const problems = problemsWithIsVisible
      const ids = problems.map((problem) => problem.id)

      problemService.getProblemsByIds.resolves(problems)

      const result = await Promise.all(ids.map((id) => loader.load(id)))

      expect(result).to.deep.equal(problems)
      expect(problemService.getProblemsByIds.calledOnceWithExactly(ids)).to.be
        .true
    })
  })
})
