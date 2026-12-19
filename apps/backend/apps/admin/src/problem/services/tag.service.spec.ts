import { Test, type TestingModule } from '@nestjs/testing'
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library'
import { expect } from 'chai'
import { stub } from 'sinon'
import {
  DuplicateFoundException,
  EntityNotExistException
} from '@libs/exception'
import { PrismaService } from '@libs/prisma'
import {
  exampleMultipleProblemTags,
  exampleProblemTags,
  exampleTag
} from '../mock/mock'
import { TagService } from './tag.service'

const db = {
  tag: {
    create: stub(),
    findUnique: stub(),
    findFirst: stub(),
    delete: stub(),
    findMany: stub()
  },
  problemTag: {
    findMany: stub()
  },
  problemTestcase: {
    findMany: stub()
  }
}

describe('TagService', () => {
  let service: TagService

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [TagService, { provide: PrismaService, useValue: db }]
    }).compile()
    service = module.get<TagService>(TagService)
  })

  describe('createTag', () => {
    it('should return a created tag', async () => {
      beforeEach(() => {
        db.tag.create.resetBehavior()
      })
      db.tag.create.resolves(exampleTag)
      const result = await service.createTag('Brute Force')
      expect(result).to.deep.equal(exampleTag)
    })

    it('should handle a duplicate exception', async () => {
      beforeEach(() => {
        db.tag.create.resetBehavior()
      })
      db.tag.create.rejects(
        new PrismaClientKnownRequestError('message', {
          code: 'P2002',
          clientVersion: '5.11.0'
        })
      )
      await expect(service.createTag('something duplicate')).to.be.rejectedWith(
        DuplicateFoundException
      )
    })
  })

  describe('deleteTag', () => {
    beforeEach(() => {
      db.tag.findFirst.reset()
      db.tag.delete.reset()
    })
    afterEach(() => {
      db.tag.findFirst.reset()
      db.tag.delete.reset()
    })

    it('should return deleted tag', async () => {
      db.tag.findFirst.resolves(exampleTag)
      db.tag.delete.resolves(exampleTag)
      const result = await service.deleteTag('Brute Force')
      expect(result).to.deep.equal(exampleTag)
    })

    it('should handle a entity not exist exception', async () => {
      db.tag.findFirst.resolves(null)
      await expect(
        service.deleteTag('something does not exist')
      ).to.be.rejectedWith(EntityNotExistException)
    })
  })
  describe('getTagsByIds', () => {
    afterEach(() => {
      db.tag.findMany.reset()
    })

    it('should return tags for multiple tagIds with a single query', async () => {
      const tagIds = [1, 2]
      const tags = [exampleTag, { ...exampleTag, id: 2 }]
      db.tag.findMany.resolves(tags)

      const result = await service.getTagsByIds(tagIds)

      expect(result).to.deep.equal(tags)
      expect(
        db.tag.findMany.calledOnceWithExactly({
          where: { id: { in: tagIds } }
        })
      ).to.be.true
    })

    it('should return an empty array when no tags exist', async () => {
      db.tag.findMany.resolves([])

      const result = await service.getTagsByIds([999])

      expect(result).to.deep.equal([])
    })
  })

  describe('getProblemTagsByProblemIds', () => {
    afterEach(() => {
      db.problemTag.findMany.reset()
    })

    it('should return problem tags for multiple problemIds', async () => {
      const problemIds = [1, 2]

      db.problemTag.findMany.resolves(exampleMultipleProblemTags)

      const result = await service.getProblemTagsByProblemIds(problemIds)

      expect(result).to.deep.equal(exampleMultipleProblemTags)

      expect(
        db.problemTag.findMany.calledOnceWithExactly({
          where: {
            problemId: {
              in: problemIds
            }
          }
        })
      ).to.be.true
    })

    it('should return an empty array when no problem tags exist', async () => {
      db.problemTag.findMany.resolves([])

      const result = await service.getProblemTagsByProblemIds([3])

      expect(result).to.deep.equal([])
    })
  })
})
