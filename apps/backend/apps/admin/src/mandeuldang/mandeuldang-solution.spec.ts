import { Test } from '@nestjs/testing'
import {
  Language,
  MandeuldangRunStatus,
  TestFileType,
  ToolType
} from '@prisma/client'
import { expect } from 'chai'
import { assert, stub } from 'sinon'
import { MandeuldangAMQPService } from '@libs/amqp'
import { UnprocessableDataException } from '@libs/exception'
import { PrismaService } from '@libs/prisma'
import { StorageService } from '@libs/storage'
import { MandeuldangPublicationService } from './mandeuldang-pub.service'
import { MandeuldangSubscriptionService } from './mandeuldang-sub.service'

describe('Mandeuldang solution messages', () => {
  const inputs = [13, 7].map((id) => ({
    baseName: String(id),
    filePath: `5/${id}.in`
  }))
  const request = {
    id: 42,
    problemId: 5,
    requesterId: 9,
    toolType: ToolType.Solution,
    status: MandeuldangRunStatus.Pending,
    requestArgs: { testcaseIds: [7, 13] }
  }
  const result = {
    messageId: '42',
    problemId: 5,
    toolType: 'solution',
    resultCode: 0,
    error: '',
    toolResult: { generatedCount: 2, requestedCount: 2, testcaseIds: [7, 13] }
  }
  const setup = async () => {
    const files = {
      findMany: stub().resolves(inputs),
      deleteMany: stub(),
      createMany: stub()
    }
    const runs = {
      create: stub().resolves(request),
      findUniqueOrThrow: stub().resolves(request),
      updateMany: stub().resolves({ count: 1 }),
      update: stub()
    }
    const tx = { mandeuldangRunRequest: runs, mandeuldangTestFile: files }
    const db = {
      ...tx,
      mandeuldangSolution: {
        findUniqueOrThrow: stub().resolves({
          filePath: 'solution.cpp',
          language: Language.Cpp
        })
      },
      $transaction: stub().callsFake((callback) => callback(tx))
    }
    const mq = {
      publishSolutionMessage: stub().resolves(),
      setMessageHandlers: stub(),
      startSubscription: stub()
    }
    const storage = {
      readObject: stub().resolves('int main(){}'),
      getObjectSize: stub().resolves(15)
    }
    const moduleRef = await Test.createTestingModule({
      providers: [
        MandeuldangPublicationService,
        MandeuldangSubscriptionService,
        { provide: PrismaService, useValue: db },
        { provide: MandeuldangAMQPService, useValue: mq },
        { provide: StorageService, useValue: storage }
      ]
    }).compile()
    moduleRef.get(MandeuldangSubscriptionService).onModuleInit()
    const receive: (msg: object) => Promise<void> =
      mq.setMessageHandlers.firstCall.args[0].onSolutionResult
    const publish = () =>
      moduleRef.get(MandeuldangPublicationService).publishSolutionMessage(5, 9)
    return { files, runs, mq, storage, publish, receive }
  }
  let ctx: Awaited<ReturnType<typeof setup>>
  beforeEach(async () => {
    ctx = await setup()
  })

  it('publishes the same sorted input IDs as the pending request', async () => {
    const { publish, runs, files, mq } = ctx
    await publish()
    expect(files.findMany.firstCall.args[0].where).to.deep.equal({
      problemId: 5,
      fileType: TestFileType.IN
    })
    assert.calledOnceWithExactly(runs.create, {
      data: {
        problemId: 5,
        requesterId: 9,
        toolType: ToolType.Solution,
        status: MandeuldangRunStatus.Pending,
        requestArgs: { testcaseIds: [7, 13] }
      }
    })
    assert.calledOnceWithExactly(mq.publishSolutionMessage, 42, {
      problemId: 5,
      solutionLanguage: Language.Cpp,
      solutionCode: 'int main(){}',
      testcaseIds: [7, 13]
    })
  })
  for (const [name, rows] of Object.entries({
    missing: [],
    duplicate: [inputs[0], inputs[0]],
    mismatched: [{ baseName: '7', filePath: '5/13.in' }]
  })) {
    it(`rejects ${name} inputs before creating the request`, async () => {
      ctx.files.findMany.resolves(rows)
      await expect(ctx.publish()).to.be.rejectedWith(UnprocessableDataException)
      assert.notCalled(ctx.runs.create)
      assert.notCalled(ctx.mq.publishSolutionMessage)
    })
  }
  it('marks a request failed if publishing fails', async () => {
    ctx.mq.publishSolutionMessage.rejects(new Error('broker unavailable'))
    await expect(ctx.publish()).to.be.rejectedWith('broker unavailable')
    const { where, data } = ctx.runs.update.firstCall.args[0]
    expect(where).to.deep.equal({ id: 42 })
    expect(data.status).to.equal(MandeuldangRunStatus.Failed)
  })
  const checkOutputs = (ids: number[], status: MandeuldangRunStatus) => {
    const { runs, files, storage } = ctx
    expect(runs.updateMany.firstCall.args[0].data.status).to.equal(status)
    expect(storage.getObjectSize.args).to.deep.equal(
      ids.map((id) => [`5/${id}.out`, 'testcase'])
    )
    assert.calledOnceWithExactly(files.deleteMany, {
      where: {
        problemId: 5,
        fileType: TestFileType.OUT,
        baseName: { in: ids.map(String) }
      }
    })
    assert.calledOnceWithExactly(files.createMany, {
      data: ids.map((id) => ({
        problemId: 5,
        baseName: String(id),
        fileName: `${id}.out`,
        filePath: `5/${id}.out`,
        fileType: TestFileType.OUT,
        fileSize: BigInt(15)
      }))
    })
  }
  it('registers only output files for a successful run', async () => {
    await ctx.receive(result)
    checkOutputs([7, 13], MandeuldangRunStatus.Success)
  })
  it('retains successful outputs on partial failure', async () => {
    await ctx.receive({
      ...result,
      resultCode: 1,
      toolResult: {
        requestedCount: 2,
        generatedCount: 1,
        testcaseIds: [13],
        errors: [{ testcaseId: 7, message: 'failed' }]
      }
    })
    checkOutputs([13], MandeuldangRunStatus.Failed)
  })
  it('ignores redelivery after success', async () => {
    ctx.runs.findUniqueOrThrow.resolves({
      ...request,
      status: MandeuldangRunStatus.Success
    })
    await ctx.receive(result)
    assert.notCalled(ctx.storage.getObjectSize)
    assert.notCalled(ctx.runs.updateMany)
  })
  it('does not register stale outputs after input replacement', async () => {
    ctx.files.findMany.resolves([inputs[0]])
    await ctx.receive(result)
    assert.calledOnceWithExactly(ctx.runs.update, {
      where: { id: 42 },
      data: { status: MandeuldangRunStatus.Failed }
    })
    assert.notCalled(ctx.files.deleteMany)
    assert.notCalled(ctx.files.createMany)
  })
  for (const ids of [[7, 99], [7], [7, 7]]) {
    it(`rejects invalid output IDs ${ids.join(',')}`, async () => {
      await expect(
        ctx.receive({
          ...result,
          toolResult: {
            ...result.toolResult,
            testcaseIds: ids,
            generatedCount: ids.length
          }
        })
      ).to.be.rejected
      assert.notCalled(ctx.storage.getObjectSize)
      assert.notCalled(ctx.runs.updateMany)
    })
  }
})
