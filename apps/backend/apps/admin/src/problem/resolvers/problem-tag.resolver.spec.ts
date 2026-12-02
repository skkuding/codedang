import { InternalServerErrorException } from '@nestjs/common'
import { Test, type TestingModule } from '@nestjs/testing'
import { expect } from 'chai'
import { stub } from 'sinon'
import { TagLoader } from '../loaders/tag.loader'
import { exampleProblemTags, exampleTag } from '../mock/mock'
import { ProblemTagResolver } from './problem-tag.resolver'

describe('ProblemTagResolver', () => {
  let resolver: ProblemTagResolver
  const tagLoader = { load: stub() }

  beforeEach(async () => {
    tagLoader.load.reset()
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProblemTagResolver,
        { provide: TagLoader, useValue: tagLoader }
      ]
    }).compile()

    resolver = module.get(ProblemTagResolver)
  })

  describe('getTag', () => {
    it('should load the tag with TagLoader', async () => {
      tagLoader.load.resolves(exampleTag)

      const result = await resolver.getTag(exampleProblemTags[0])

      expect(result).to.deep.equal(exampleTag)
      expect(tagLoader.load.calledOnceWithExactly(exampleProblemTags[0].tagId))
        .to.be.true
    })

    it('should throw InternalServerErrorException when loading fails', async () => {
      tagLoader.load.rejects(new Error('fail'))

      await expect(resolver.getTag(exampleProblemTags[0])).to.be.rejectedWith(
        InternalServerErrorException
      )
    })
  })
})
