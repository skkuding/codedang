import { Injectable } from '@nestjs/common'
import {
  Language,
  MandeuldangRunStatus,
  ToolType,
  TestFileType
} from '@prisma/client'
import { MandeuldangAMQPService } from '@libs/amqp'
import { UnprocessableDataException } from '@libs/exception'
import { PrismaService } from '@libs/prisma'
import { StorageService } from '@libs/storage'

@Injectable()
export class MandeuldangPublicationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly amqpService: MandeuldangAMQPService,
    private readonly storageService: StorageService
  ) {}

  async publishGeneratorMessage(
    problemId: number,
    requesterId: number,
    generatorArgs: string[],
    testcaseCount: number
  ) {
    //DB에서 generator, solution 조회
    const generator = await this.prisma.mandeuldangTool.findUniqueOrThrow({
      where: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        problemId_toolType: {
          problemId,
          toolType: ToolType.Generator
        }
      }
    })

    const solution = await this.prisma.mandeuldangSolution.findUniqueOrThrow({
      where: { problemId }
    })

    const [generatorCode, solutionCode] = await Promise.all([
      this.storageService.readObject(generator.filePath, 'mandeuldang'),
      this.storageService.readObject(solution.filePath, 'mandeuldang')
    ])

    const request = await this.prisma.mandeuldangRunRequest.create({
      data: {
        problemId,
        requesterId,
        toolType: ToolType.Generator,
        status: MandeuldangRunStatus.Pending
      }
    })

    //실행 요청 메시지 publish
    try {
      await this.amqpService.publishGeneratorMessage(request.id, problemId, {
        generatorLanguage: Language.Cpp,
        generatorCode,
        generatorArgs,
        solutionLanguage: solution.language,
        solutionCode,
        testcaseCount
      })
    } catch (error) {
      await this.prisma.mandeuldangRunRequest.update({
        where: { id: request.id },
        data: { status: MandeuldangRunStatus.Failed, completedAt: new Date() }
      })
      throw error
    }

    return request
  }

  async publishValidatorMessage(problemId: number, requesterId: number) {
    const validator = await this.prisma.mandeuldangTool.findUniqueOrThrow({
      where: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        problemId_toolType: { problemId, toolType: ToolType.Validator }
      }
    })

    const validatorCode = await this.storageService.readObject(
      validator.filePath,
      'mandeuldang'
    )

    const request = await this.prisma.mandeuldangRunRequest.create({
      data: {
        problemId,
        requesterId,
        toolType: ToolType.Validator,
        status: MandeuldangRunStatus.Pending
      }
    })

    try {
      await this.amqpService.publishValidatorMessage(request.id, problemId, {
        problemId,
        language: Language.Cpp,
        validatorCode
      })
    } catch (error) {
      await this.prisma.mandeuldangRunRequest.update({
        where: { id: request.id },
        data: { status: MandeuldangRunStatus.Failed, completedAt: new Date() }
      })
      throw error
    }

    return request
  }

  async publishSolutionMessage(problemId: number, requesterId: number) {
    const solution = await this.prisma.mandeuldangSolution.findUniqueOrThrow({
      where: { problemId }
    })

    const inputFiles = await this.prisma.mandeuldangTestFile.findMany({
      where: {
        problemId,
        fileType: TestFileType.IN
      },
      select: {
        baseName: true,
        filePath: true
      }
    })

    if (inputFiles.length === 0) {
      throw new UnprocessableDataException(
        'Generate input testcases before running the solution'
      )
    }

    const testcaseIds = inputFiles.map(({ baseName, filePath }) => {
      const testcaseId = Number(baseName)

      if (
        !Number.isSafeInteger(testcaseId) ||
        testcaseId <= 0 ||
        String(testcaseId) !== baseName ||
        filePath !== `${problemId}/${testcaseId}.in`
      ) {
        throw new UnprocessableDataException(
          `Invalid generated input file: ${filePath}`
        )
      }

      return testcaseId
    })

    if (new Set(testcaseIds).size !== testcaseIds.length) {
      throw new UnprocessableDataException('Duplicate input testcase IDs')
    }

    testcaseIds.sort((a, b) => a - b)

    const solutionCode = await this.storageService.readObject(
      solution.filePath,
      'mandeuldang'
    )

    const request = await this.prisma.mandeuldangRunRequest.create({
      data: {
        problemId,
        requesterId,
        toolType: ToolType.Solution,
        status: MandeuldangRunStatus.Pending,
        requestArgs: { testcaseIds }
      }
    })

    try {
      await this.amqpService.publishSolutionMessage(request.id, {
        problemId,
        solutionLanguage: solution.language,
        solutionCode,
        testcaseIds
      })
    } catch (error) {
      await this.prisma.mandeuldangRunRequest.update({
        where: { id: request.id },
        data: {
          status: MandeuldangRunStatus.Failed,
          completedAt: new Date()
        }
      })
      throw error
    }

    return request
  }
}
