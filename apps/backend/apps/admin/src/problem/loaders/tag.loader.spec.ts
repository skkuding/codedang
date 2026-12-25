import { Test, type TestingModule } from '@nestjs/testing'
import { expect } from 'chai'
import { stub } from 'sinon'
import { EntityNotExistException } from '@libs/exception'
import { exampleTag } from '../mock/mock'
import { TagService } from '../services/tag.service'
import { TagLoader } from './tag.loader'

describe('TagLoader', () => {
  let loader: TagLoader

  const tagService = {
    getTagsByIds: stub()
  }

  const tags = [
    exampleTag,
    { ...exampleTag, id: 2, name: 'Dynamic Programming' }
  ]

  beforeEach(async () => {
    tagService.getTagsByIds.reset()

    const module: TestingModule = await Test.createTestingModule({
      providers: [TagLoader, { provide: TagService, useValue: tagService }]
    }).compile()

    loader = await module.resolve(TagLoader)
  })

  describe('load', () => {
    it('should batch multiple tag requests into a single query', async () => {
      tagService.getTagsByIds.resolves(tags)

      const result = await Promise.all([loader.load(1), loader.load(2)])

      expect(result).to.deep.equal(tags)
      expect(tagService.getTagsByIds.calledOnceWithExactly([1, 2])).to.be.true
    })

    it('should request the same tagId only once', async () => {
      tagService.getTagsByIds.resolves([tags[0]])

      const result = await Promise.all([
        loader.load(1),
        loader.load(1),
        loader.load(1)
      ])

      expect(result).to.deep.equal([tags[0], tags[0], tags[0]])
      expect(tagService.getTagsByIds.calledOnceWithExactly([1])).to.be.true
    })

    it('should preserve the order of requested tagIds', async () => {
      // findMany does not guarantee order
      tagService.getTagsByIds.resolves([tags[1], tags[0]])

      const result = await Promise.all([loader.load(1), loader.load(2)])

      expect(result).to.deep.equal([tags[0], tags[1]])
    })

    it('should reject only the missing tagId with EntityNotExistException', async () => {
      tagService.getTagsByIds.resolves([tags[0]])

      const [found, missing] = await Promise.allSettled([
        loader.load(1),
        loader.load(999)
      ])

      expect(found.status).to.equal('fulfilled')
      expect(missing.status).to.equal('rejected')
      expect((missing as PromiseRejectedResult).reason).to.be.instanceOf(
        EntityNotExistException
      )
    })
  })
})
