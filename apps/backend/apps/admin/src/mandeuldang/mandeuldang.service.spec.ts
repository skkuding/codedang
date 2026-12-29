import { ForbiddenException } from '@nestjs/common'
import { Role, ToolType } from '@prisma/client'
import { expect } from 'chai'
import { stub } from 'sinon'
import { PrismaService } from '@libs/prisma'
import type { FileService } from './file/file.service'
import type { MandeuldangPublicationService } from './mandeuldang-pub.service'
import { MandeuldangService } from './mandeuldang.service'

describe('MandeuldangService', () => {
  const problemId = 1
  const userId = 2

  const setup = () => {
    const verifyToolAccess = stub().resolves()
    const publishGeneratorMessage = stub().resolves({ id: 10 })
    const publishValidatorMessage = stub().resolves({ id: 11 })
    const findMany = stub().resolves([])
    const service = new MandeuldangService(
      { verifyToolAccess } as unknown as FileService,
      {
        publishGeneratorMessage,
        publishValidatorMessage
      } as unknown as MandeuldangPublicationService,
      {
        mandeuldangRunRequest: { findMany },
        getPaginator: PrismaService.prototype.getPaginator
      } as unknown as PrismaService
    )
    return {
      service,
      verifyToolAccess,
      publishGeneratorMessage,
      publishValidatorMessage,
      findMany
    }
  }

  it('should publish the generator request after checking access', async () => {
    const { service, verifyToolAccess, publishGeneratorMessage } = setup()

    await service.runGenerator(problemId, userId, Role.User, ['10'], 3)

    expect(verifyToolAccess.calledOnceWith(problemId, userId, Role.User)).to.be
      .true
    expect(publishGeneratorMessage.calledOnceWith(problemId, userId, ['10'], 3))
      .to.be.true
  })

  it('should publish the validator request after checking access', async () => {
    const { service, verifyToolAccess, publishValidatorMessage } = setup()

    await service.runValidator(problemId, userId, Role.User)

    expect(verifyToolAccess.calledOnceWith(problemId, userId, Role.User)).to.be
      .true
    expect(publishValidatorMessage.calledOnceWith(problemId, userId)).to.be.true
  })

  it('should not publish run requests without tool access', async () => {
    const {
      service,
      verifyToolAccess,
      publishGeneratorMessage,
      publishValidatorMessage
    } = setup()
    verifyToolAccess.rejects(new ForbiddenException())

    const results = await Promise.allSettled([
      service.runGenerator(problemId, userId, Role.User, [], 1),
      service.runValidator(problemId, userId, Role.User)
    ])

    for (const result of results) {
      expect(result.status).to.equal('rejected')
      expect((result as PromiseRejectedResult).reason).to.be.instanceOf(
        ForbiddenException
      )
    }
    expect(publishGeneratorMessage.called).to.be.false
    expect(publishValidatorMessage.called).to.be.false
  })

  it('should return the latest run requests after checking access', async () => {
    const { service, verifyToolAccess, findMany } = setup()
    const runRequests = [{ id: 11 }, { id: 10 }]
    findMany.resolves(runRequests)

    const result = await service.getRunRequests(
      problemId,
      userId,
      Role.User,
      null,
      null,
      10
    )

    expect(result).to.deep.equal(runRequests)
    expect(verifyToolAccess.calledOnceWith(problemId, userId, Role.User)).to.be
      .true
    expect(findMany.firstCall.args[0]).to.deep.include({
      where: { problemId },
      orderBy: { id: 'desc' },
      take: 10
    })
  })

  it('should filter run requests by tool type and cursor', async () => {
    const { service, findMany } = setup()

    await service.getRunRequests(
      problemId,
      userId,
      Role.User,
      ToolType.Validator,
      11,
      5
    )

    expect(findMany.firstCall.args[0]).to.deep.equal({
      cursor: { id: 11 },
      skip: 1,
      where: { problemId, toolType: ToolType.Validator },
      orderBy: { id: 'desc' },
      take: 5
    })
  })

  it('should not return run requests without tool access', async () => {
    const { service, verifyToolAccess, findMany } = setup()
    verifyToolAccess.rejects(new ForbiddenException())

    const [result] = await Promise.allSettled([
      service.getRunRequests(problemId, userId, Role.User, null, null, 10)
    ])

    expect(result.status).to.equal('rejected')
    expect((result as PromiseRejectedResult).reason).to.be.instanceOf(
      ForbiddenException
    )
    expect(findMany.called).to.be.false
  })
})
