import { ValidationPipe } from '@nestjs/common'
import { expect } from 'chai'
import { GetCourseQnAsFilterDto } from './qna.dto'

describe('GetCourseQnAsFilterDto', () => {
  // Same options as the global pipe in apps/client/src/main.ts
  const pipe = new ValidationPipe({ whitelist: true })

  const transform = async (query: Record<string, string>) =>
    (await pipe.transform(query, {
      type: 'query',
      metatype: GetCourseQnAsFilterDto
    })) as GetCourseQnAsFilterDto

  describe('isAnswered', () => {
    it("should convert 'true' to true", async () => {
      expect((await transform({ isAnswered: 'true' })).isAnswered).to.equal(
        true
      )
    })

    it("should convert '1' to true", async () => {
      expect((await transform({ isAnswered: '1' })).isAnswered).to.equal(true)
    })

    it("should convert 'false' to false", async () => {
      expect((await transform({ isAnswered: 'false' })).isAnswered).to.equal(
        false
      )
    })

    it("should convert '0' to false", async () => {
      expect((await transform({ isAnswered: '0' })).isAnswered).to.equal(false)
    })

    it('should leave isAnswered undefined when the filter is not given', async () => {
      const filter = await transform({ categories: 'General' })

      expect(filter.isAnswered).to.be.undefined
      expect(filter.categories).to.deep.equal(['General'])
    })

    it('should leave isAnswered undefined when no query parameter is given', async () => {
      expect((await transform({})).isAnswered).to.be.undefined
    })
  })
})
