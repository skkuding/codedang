import { ForbiddenException } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  MandeuldangRunStatus,
  Role,
  TestFileType,
  ToolType
} from '@prisma/client'
import { expect } from 'chai'
import { assert, stub } from 'sinon'
import { UnprocessableDataException } from '@libs/exception'
import { PrismaService } from '@libs/prisma'
import { StorageService } from '@libs/storage'
import { FileService } from './file.service'

describe('FileService deletion', () => {
  const problemId = 10
  const userId = 5
  const input = {
    id: 31,
    baseName: '7',
    fileType: TestFileType.IN,
    filePath: '10/7.in'
  }
  const output = {
    id: 32,
    baseName: '7',
    fileType: TestFileType.OUT,
    filePath: '10/7.out'
  }

  const createMocks = () => {
    const db = {
      mandeuldangProblem: {
        findUniqueOrThrow: stub().resolves({
          createdById: userId,
          mandeuldangCollaborators: []
        })
      },
      mandeuldangRunRequest: { findFirst: stub().resolves(null) },
      mandeuldangTestFile: {
        findMany: stub().resolves([]),
        deleteMany: stub().resolves()
      },
      mandeuldangTool: { findUniqueOrThrow: stub(), delete: stub() }
    }
    const storage = {
      deleteObjects: stub().resolves(),
      deleteObject: stub().resolves()
    }
    return { db, storage }
  }

  let service: FileService
  let mocks: ReturnType<typeof createMocks>

  beforeEach(async () => {
    mocks = createMocks()
    const moduleRef = await Test.createTestingModule({
      providers: [
        FileService,
        { provide: PrismaService, useValue: mocks.db },
        { provide: StorageService, useValue: mocks.storage }
      ]
    }).compile()
    service = moduleRef.get(FileService)
  })

  const remove = (type: TestFileType) => {
    return service.deleteMandeuldangTestcase(problemId, type, userId, Role.User)
  }

  const expectNoDeletion = () => {
    assert.notCalled(mocks.storage.deleteObjects)
    assert.notCalled(mocks.db.mandeuldangTestFile.deleteMany)
  }

  for (const { type, types, files } of [
    {
      type: TestFileType.IN,
      types: [TestFileType.IN, TestFileType.OUT],
      files: [input, output]
    },
    { type: TestFileType.OUT, types: [TestFileType.OUT], files: [output] }
  ]) {
    it(`deletes only the selected files for ${type} in this problem`, async () => {
      const table = mocks.db.mandeuldangTestFile
      table.findMany.resolves(files)
      expect(await remove(type)).to.equal(true)
      assert.calledOnce(table.findMany)
      expect(table.findMany.firstCall.args[0].where).to.deep.equal({
        problemId,
        fileType: { in: types }
      })
      assert.calledOnceWithExactly(
        mocks.storage.deleteObjects,
        files.map((file) => file.filePath),
        'testcase'
      )
      assert.calledOnceWithExactly(table.deleteMany, {
        where: { problemId, id: { in: files.map((file) => file.id) } }
      })
      assert.callOrder(mocks.storage.deleteObjects, table.deleteMany)
      assert.notCalled(mocks.db.mandeuldangTool.delete)
    })
  }

  it('deletes an input before an output has been generated', async () => {
    mocks.db.mandeuldangTestFile.findMany.resolves([input])
    await remove(TestFileType.IN)
    assert.calledOnceWithExactly(
      mocks.storage.deleteObjects,
      [input.filePath],
      'testcase'
    )
    assert.calledOnceWithExactly(mocks.db.mandeuldangTestFile.deleteMany, {
      where: { problemId, id: { in: [input.id] } }
    })
  })

  it('keeps testcases when deleting the generator', async () => {
    const tool = { id: 9, filePath: 'mandeuldang/10/tools/Generator' }
    mocks.db.mandeuldangTool.findUniqueOrThrow.resolves(tool)
    mocks.db.mandeuldangTool.delete.resolves(tool)
    await service.deleteMandeuldangToolFile(
      problemId,
      ToolType.Generator,
      userId,
      Role.User
    )
    assert.calledOnceWithExactly(
      mocks.storage.deleteObject,
      tool.filePath,
      'mandeuldang'
    )
    assert.calledOnceWithExactly(mocks.db.mandeuldangTool.delete, {
      where: { id: tool.id }
    })
    expectNoDeletion()
  })

  it('succeeds when files have already been deleted', async () => {
    expect(await remove(TestFileType.OUT)).to.equal(true)
    expectNoDeletion()
  })

  it('denies a non-collaborator before reading files', async () => {
    mocks.db.mandeuldangProblem.findUniqueOrThrow.resolves({
      createdById: 99,
      mandeuldangCollaborators: []
    })
    await expect(remove(TestFileType.IN)).to.be.rejectedWith(ForbiddenException)
    assert.notCalled(mocks.db.mandeuldangTestFile.findMany)
    expectNoDeletion()
  })

  for (const status of [
    MandeuldangRunStatus.Pending,
    MandeuldangRunStatus.Running
  ]) {
    it(`blocks deletion while a request is ${status}`, async () => {
      const find = mocks.db.mandeuldangRunRequest.findFirst
      find.resolves({ id: 1 })
      await expect(remove(TestFileType.IN)).to.be.rejectedWith(
        UnprocessableDataException
      )
      const { where } = find.firstCall.args[0]
      expect(where.problemId).to.equal(problemId)
      expect(where.status.in).to.include(status)
      expectNoDeletion()
    })
  }

  it('rejects the entire batch if a key belongs to another problem', async () => {
    mocks.db.mandeuldangTestFile.findMany.resolves([
      input,
      { ...output, filePath: '11/7.out' }
    ])
    await expect(remove(TestFileType.IN)).to.be.rejectedWith(
      UnprocessableDataException
    )
    expectNoDeletion()
  })

  it('keeps metadata when storage deletion fails', async () => {
    mocks.db.mandeuldangTestFile.findMany.resolves([output])
    mocks.storage.deleteObjects.rejects(new Error('storage failure'))
    await expect(remove(TestFileType.OUT)).to.be.rejectedWith('storage failure')
    assert.notCalled(mocks.db.mandeuldangTestFile.deleteMany)
  })
})
