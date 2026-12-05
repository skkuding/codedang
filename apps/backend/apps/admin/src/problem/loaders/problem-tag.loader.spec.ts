import { Test, type TestingModule } from '@nestjs/testing'
import { expect } from 'chai'
import { stub } from 'sinon'
import { exampleMultipleProblemTags } from '../mock/mock'
import { TagService } from '../services/tag.service'
import { ProblemTagLoader } from './problem-tag.loader'

describe('ProblemTagLoader', () => {
  let loader: ProblemTagLoader

  const tagService = {
    getProblemTagsByProblemIds: stub()
  }

  const problemTags = exampleMultipleProblemTags

  beforeEach(async () => {
    tagService.getProblemTagsByProblemIds.reset()

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProblemTagLoader,
        { provide: TagService, useValue: tagService }
      ]
    }).compile()

    loader = await module.resolve(ProblemTagLoader)
  })

  describe('load', () => {
    it('should batch and group problem tag requests', async () => {
      const ids = [1, 2]

      tagService.getProblemTagsByProblemIds.resolves(problemTags)

      const result = await Promise.all(ids.map((id) => loader.load(id)))

      expect(result).to.deep.equal([
        [problemTags[0], problemTags[1]],
        [problemTags[2]]
      ])

      expect(tagService.getProblemTagsByProblemIds.calledOnceWithExactly(ids))
        .to.be.true
    })

    it('should preserve the order of requested problemIds', async () => {
      tagService.getProblemTagsByProblemIds.resolves(problemTags)

      const result = await Promise.all([loader.load(2), loader.load(1)])

      expect(result).to.deep.equal([
        [problemTags[2]],
        [problemTags[0], problemTags[1]]
      ])
    })

    it('should return an empty array for problems without tags', async () => {
      tagService.getProblemTagsByProblemIds.resolves([])

      expect(await loader.load(3)).to.deep.equal([])
    })

    it('should cache duplicate problemId requests', async () => {
      tagService.getProblemTagsByProblemIds.resolves(problemTags.slice(0, 2))

      await loader.load(1)
      await loader.load(1)

      expect(tagService.getProblemTagsByProblemIds.calledOnceWithExactly([1]))
        .to.be.true
    })
  })
})
