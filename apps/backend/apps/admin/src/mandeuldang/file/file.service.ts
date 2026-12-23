import { ForbiddenException, Injectable } from '@nestjs/common'
import {
  CollaboratorRole,
  CollaboratorStatus,
  MandeuldangRunStatus,
  Role,
  TestFileType,
  ToolType
} from '@prisma/client'
import type { FileUpload } from 'graphql-upload/processRequest.mjs'
import { UnprocessableDataException } from '@libs/exception'
import { PrismaService } from '@libs/prisma'
import { StorageService } from '@libs/storage'

const MAX_TOOL_FILE_SIZE = 10 * 1024 * 1024 // 10MB
const ALLOWED_TOOL_EXTENSIONS = ['.cpp', '.cc', '.cxx'] // C++만 허용

@Injectable()
export class FileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService
  ) {}

  async verifyToolAccess(
    problemId: number,
    userId: number,
    userRole: Role
  ): Promise<void> {
    if (userRole !== Role.User) {
      return
    }

    const problem = await this.prisma.mandeuldangProblem.findUniqueOrThrow({
      where: {
        id: problemId
      },
      select: {
        createdById: true,
        mandeuldangCollaborators: {
          where: {
            userId,
            status: CollaboratorStatus.Active
          },
          select: {
            role: true
          }
        }
      }
    })

    const isCreator = problem.createdById === userId

    const hasEditPermission = problem.mandeuldangCollaborators.some(
      (collaborator) =>
        collaborator.role === CollaboratorRole.Owner ||
        collaborator.role === CollaboratorRole.Editor
    )

    if (!isCreator && !hasEditPermission) {
      throw new ForbiddenException(
        'You do not have permission to manage tools for this problem'
      )
    }
  }

  async uploadMandeuldangToolFile(
    problemId: number,
    toolType: ToolType,
    file: FileUpload,
    userId: number,
    userRole: Role
  ) {
    await this.verifyToolAccess(problemId, userId, userRole)

    if (toolType === ToolType.Solution) {
      throw new UnprocessableDataException(
        'Solution files must be managed through the solution API'
      )
    }

    const { filename, createReadStream } = file

    if (!ALLOWED_TOOL_EXTENSIONS.some((ext) => filename.endsWith(ext))) {
      throw new UnprocessableDataException(
        `Unsupported file extension. Allowed: ${ALLOWED_TOOL_EXTENSIONS.join(', ')}`
      )
    }

    //ReadStream → [chunk1, chunk2, chunk3, ...] → Buffer.concat
    //→ 최종 Buffer로 변환해 → S3에 저장
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of createReadStream()) {
      total += chunk.length
      if (total > MAX_TOOL_FILE_SIZE) {
        throw new UnprocessableDataException('File size exceeds maximum limit')
      }
      chunks.push(chunk)
    }
    const fileContent = Buffer.concat(chunks).toString('utf-8')

    // S3에 저장
    const filePath = `mandeuldang/${problemId}/tools/${toolType}`
    await this.storageService.uploadObject(
      filePath,
      fileContent,
      'cpp',
      undefined,
      'mandeuldang'
    )

    // DB엔 경로만 저장
    const tool = await this.prisma.mandeuldangTool.upsert({
      // eslint-disable-next-line @typescript-eslint/naming-convention
      where: { problemId_toolType: { problemId, toolType } },
      update: { fileName: filename, filePath },
      create: { problemId, toolType, fileName: filename, filePath }
    })
    return tool
  }

  async deleteMandeuldangToolFile(
    problemId: number,
    toolType: ToolType,
    userId: number,
    userRole: Role
  ) {
    await this.verifyToolAccess(problemId, userId, userRole)

    if (toolType === ToolType.Solution) {
      throw new UnprocessableDataException(
        'Solution files must be managed through the solution API'
      )
    }

    const tool = await this.prisma.mandeuldangTool.findUniqueOrThrow({
      // eslint-disable-next-line @typescript-eslint/naming-convention
      where: { problemId_toolType: { problemId, toolType } }
    })

    await this.storageService.deleteObject(tool.filePath, 'mandeuldang')

    return this.prisma.mandeuldangTool.delete({
      where: { id: tool.id }
    })
  }

  async deleteMandeuldangTestcase(
    problemId: number,
    fileType: TestFileType,
    userId: number,
    userRole: Role
  ): Promise<boolean> {
    await this.verifyToolAccess(problemId, userId, userRole)

    const activeRequest = await this.prisma.mandeuldangRunRequest.findFirst({
      where: {
        problemId,
        status: {
          in: [MandeuldangRunStatus.Pending, MandeuldangRunStatus.Running]
        }
      },
      select: { id: true }
    })

    if (activeRequest) {
      throw new UnprocessableDataException(
        'Cannot delete testcases while a tool is running'
      )
    }

    // INPUT 삭제 시 연결된 OUTPUT도 함께 삭제
    const fileTypes =
      fileType === TestFileType.IN
        ? [TestFileType.IN, TestFileType.OUT]
        : [TestFileType.OUT]

    const files = await this.prisma.mandeuldangTestFile.findMany({
      where: {
        problemId,
        fileType: { in: fileTypes }
      },
      select: {
        id: true,
        baseName: true,
        fileType: true,
        filePath: true
      }
    })

    if (files.length === 0) {
      return true
    }

    const keys = files.map((file) => {
      const testcaseId = Number(file.baseName)
      const ext = file.fileType === TestFileType.IN ? 'in' : 'out'

      if (
        !Number.isSafeInteger(testcaseId) ||
        testcaseId <= 0 ||
        String(testcaseId) !== file.baseName ||
        file.filePath !== `${problemId}/${testcaseId}.${ext}`
      ) {
        throw new UnprocessableDataException('Invalid testcase file path')
      }

      return file.filePath
    })

    await this.storageService.deleteObjects(keys, 'testcase')

    await this.prisma.mandeuldangTestFile.deleteMany({
      where: {
        problemId,
        id: {
          in: files.map((file) => file.id)
        }
      }
    })

    return true
  }
}
