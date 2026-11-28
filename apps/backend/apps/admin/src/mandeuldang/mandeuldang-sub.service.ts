import { Injectable, Logger, type OnModuleInit } from '@nestjs/common'
import {
  MandeuldangRunStatus,
  TestFileType,
  ToolType,
  type Prisma
} from '@prisma/client'
import { plainToInstance } from 'class-transformer'
import { validateOrReject, ValidationError } from 'class-validator'
import { Span } from 'nestjs-otel'
import { MandeuldangAMQPService } from '@libs/amqp'
import { UnprocessableDataException } from '@libs/exception'
import { PrismaService } from '@libs/prisma'
import { StorageService } from '@libs/storage'
import {
  GeneratorResultDto,
  ValidatorResultDto,
  SolutionResultDto
} from './model/mandeuldang-tool-result.dto'

@Injectable()
export class MandeuldangSubscriptionService implements OnModuleInit {
  private readonly logger = new Logger(MandeuldangSubscriptionService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly amqpService: MandeuldangAMQPService,
    private readonly storageService: StorageService
  ) {}

  onModuleInit() {
    this.amqpService.setMessageHandlers({
      onGenerateResult: async (msg: object) => {
        try {
          this.logger.debug(
            msg,
            'Received Mandeuldang Generator Result Message'
          )
          const res = await this.validateGeneratorResultMessage(msg)
          await this.handleGeneratorResult(res)
        } catch (error) {
          this.logError(error, 'Unexpected generator result error')
          throw error
        }
      },
      onValidateResult: async (msg: object) => {
        try {
          this.logger.debug(
            msg,
            'Received Mandeuldang Validator Result Message'
          )
          const res = await this.validateValidatorResultMessage(msg)
          await this.handleValidatorResult(res)
        } catch (error) {
          this.logError(error, 'Unexpected validator result error')
          throw error
        }
      },
      onSolutionResult: async (msg: object) => {
        try {
          const res = await this.validateSolutionResultMessage(msg)
          await this.handleSolutionResult(res)
        } catch (error) {
          this.logError(error, 'Unexpected solution result error')
          throw error
        }
      }
    })

    this.amqpService.startSubscription()
  }

  private async updateLatestRuns(
    tx: Prisma.TransactionClient,
    problemId: number
  ): Promise<void> {
    const tools = await tx.mandeuldangTool.findMany({
      where: { problemId }
    })

    const latestRuns = await Promise.all(
      tools.map((tool) =>
        tx.mandeuldangRunRequest.findFirst({
          where: {
            problemId,
            toolType: tool.toolType
          },
          orderBy: { submittedAt: 'desc' }
        })
      )
    )

    const allPassed =
      latestRuns.length > 0 &&
      latestRuns.every((run) => run?.status === MandeuldangRunStatus.Success)

    await tx.mandeuldangProblem.update({
      where: { id: problemId },
      data: { lastRunPass: allPassed }
    })
  }
  /**
   * Generator를 실행한 결과 메세지를 class-validator를 통해 검증합니다.
   *
   * @param msg RabbitMQ에서 전달받은 raw 메세지 객체
   * validateOrReject(): DTO 인스턴스가 데코레이터 조건을 만족하면 통과하고, 만족하지 않으면 예외를 던지는 메서드
   * @returns 검증을 거친 GeneratorResultDto 객체
   */
  @Span()
  async validateGeneratorResultMessage(
    msg: object
  ): Promise<GeneratorResultDto> {
    const res = plainToInstance(GeneratorResultDto, msg)
    await validateOrReject(res, {
      whitelist: true,
      forbidNonWhitelisted: true
    })

    return res
  }

  /**
   * Validator를 실행한 결과 메세지를 class-validator를 통해 검증합니다.
   *
   * @param msg RabbitMQ에서 전달받은 raw 메세지 객체
   * validateOrReject(): DTO 인스턴스가 데코레이터 조건을 만족하면 통과하고, 만족하지 않으면 예외를 던지는 메서드
   * @returns 검증을 거친 ValidatorResultDto 객체
   */
  @Span()
  async validateValidatorResultMessage(
    msg: object
  ): Promise<ValidatorResultDto> {
    const res = plainToInstance(ValidatorResultDto, msg)
    await validateOrReject(res, {
      whitelist: true,
      forbidNonWhitelisted: true
    })

    return res
  }

  @Span()
  async handleGeneratorResult(msg: GeneratorResultDto): Promise<void> {
    const requestId = Number(msg.messageId)
    if (!Number.isSafeInteger(requestId) || requestId <= 0) {
      throw new UnprocessableDataException(
        `Invalid messageId format: ${msg.messageId}`
      )
    }

    const request = await this.prisma.mandeuldangRunRequest.findUniqueOrThrow({
      where: {
        id: requestId
      }
    })

    if (msg.problemId !== request.problemId) {
      throw new UnprocessableDataException(
        `problemId mismatch: expected ${request.problemId}, received ${msg.problemId}`
      )
    }

    const problemId = request.problemId
    const isSuccess = msg.resultCode === 0
    let testFileData: Prisma.MandeuldangTestFileCreateManyInput[] = []

    if (isSuccess && msg.toolResult?.testcaseIds?.length) {
      const fileRequests = msg.toolResult?.testcaseIds.flatMap((testcaseId) => {
        const baseName = String(testcaseId)
        return (['in', 'out'] as const).map((ext) => ({
          fileName: `${baseName}.${ext}`,
          baseName,
          ext
        }))
      })

      testFileData = await Promise.all(
        fileRequests.map(async ({ fileName, baseName, ext }) => {
          const filePath = `${problemId}/${fileName}`
          const fileSize = await this.storageService.getObjectSize(
            filePath,
            'testcase'
          )

          return {
            problemId,
            fileName,
            baseName,
            fileType: ext === 'in' ? TestFileType.IN : TestFileType.OUT,
            filePath,
            fileSize: BigInt(fileSize)
          }
        })
      )
    }

    // S3 조회 후에 DB를 변경합니다.
    await this.prisma.$transaction(async (tx) => {
      if (testFileData.length > 0) {
        await tx.mandeuldangTestFile.deleteMany({
          where: { problemId }
        })

        await tx.mandeuldangTestFile.createMany({ data: testFileData })
      }

      await tx.mandeuldangRunRequest.update({
        where: { id: requestId },
        data: {
          status: isSuccess
            ? MandeuldangRunStatus.Success
            : MandeuldangRunStatus.Failed,
          resultCode: msg.resultCode,
          completedAt: new Date()
        }
      })

      await this.updateLatestRuns(tx, problemId)
    })

    this.logger.log(
      {
        requestId: request.id,
        problemId: request.problemId,
        resultCode: msg.resultCode,
        isSuccess,
        generatedCount: msg.toolResult?.generatedCount,
        requestedCount: msg.toolResult?.requestedCount
      },
      'Handled Mandeuldang Generator Result Message'
    )
  }

  @Span()
  async handleValidatorResult(msg: ValidatorResultDto): Promise<void> {
    const requestId = Number(msg.messageId)
    if (!Number.isSafeInteger(requestId) || requestId <= 0) {
      throw new UnprocessableDataException(
        `Invalid messageId format: ${msg.messageId}`
      )
    }

    const request = await this.prisma.mandeuldangRunRequest.findUniqueOrThrow({
      where: {
        id: requestId
      }
    })

    if (msg.problemId !== request.problemId) {
      throw new UnprocessableDataException(
        `problemId mismatch: expected ${request.problemId}, received ${msg.problemId}`
      )
    }

    const problemId = request.problemId
    const isSuccess =
      msg.resultCode === 0 && msg.toolResult?.isAllValid === true
    const now = new Date()

    await this.prisma.$transaction(async (tx) => {
      await tx.mandeuldangRunRequest.update({
        where: { id: requestId },
        data: {
          status: isSuccess
            ? MandeuldangRunStatus.Success
            : MandeuldangRunStatus.Failed,
          resultCode: msg.resultCode,
          completedAt: now
        }
      })

      await this.updateLatestRuns(tx, problemId)
    })

    this.logger.log(
      {
        requestId: request.id,
        problemId: request.problemId,
        isAllValid: msg.toolResult?.isAllValid,
        testcaseCount: msg.toolResult?.testcaseCount
      },
      'Handled Mandeuldang Validator Result Message'
    )
  }

  private logError(error: unknown, message: string) {
    if (
      Array.isArray(error) &&
      error.every((e) => e instanceof ValidationError)
    ) {
      this.logger.error(JSON.stringify(error, null, 2), 'Message format error')
      return
    }

    this.logger.error(error, message)
  }

  @Span()
  async validateSolutionResultMessage(msg: object): Promise<SolutionResultDto> {
    const res = plainToInstance(SolutionResultDto, msg)

    await validateOrReject(res, {
      whitelist: true,
      forbidNonWhitelisted: true
    })

    return res
  }

  private getSolutionTestcaseIds(requestArgs: Prisma.JsonValue): number[] {
    if (
      requestArgs === null ||
      typeof requestArgs !== 'object' ||
      Array.isArray(requestArgs)
    ) {
      throw new UnprocessableDataException('Missing solution request arguments')
    }

    const ids = requestArgs.testcaseIds

    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      !ids.every(
        (id) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0
      )
    ) {
      throw new UnprocessableDataException(
        'Invalid solution request testcase IDs'
      )
    }

    const testcaseIds = ids as number[]

    if (new Set(testcaseIds).size !== testcaseIds.length) {
      throw new UnprocessableDataException(
        'Duplicate solution request testcase IDs'
      )
    }

    return testcaseIds
  }

  @Span()
  async handleSolutionResult(msg: SolutionResultDto): Promise<void> {
    const requestId = Number(msg.messageId)

    if (!Number.isSafeInteger(requestId) || requestId <= 0) {
      throw new UnprocessableDataException(
        `Invalid messageId format: ${msg.messageId}`
      )
    }

    const request = await this.prisma.mandeuldangRunRequest.findUniqueOrThrow({
      where: { id: requestId }
    })

    if (
      request.problemId !== msg.problemId ||
      request.toolType !== ToolType.Solution
    ) {
      throw new UnprocessableDataException(
        'Solution result does not match its request'
      )
    }

    // 처리 완료된 메시지의 재전달은 무시합니다.
    if (
      request.status === MandeuldangRunStatus.Success ||
      request.status === MandeuldangRunStatus.Failed
    ) {
      return
    }

    const requestedIds = this.getSolutionTestcaseIds(request.requestArgs)
    const requestedSet = new Set(requestedIds)
    const successfulIds = msg.toolResult?.testcaseIds ?? []
    const failedIds =
      msg.toolResult?.errors?.map((error) => error.testcaseId) ?? []

    const returnedIds = [...successfulIds, ...failedIds]

    if (
      new Set(returnedIds).size !== returnedIds.length ||
      returnedIds.some((id) => !requestedSet.has(id))
    ) {
      throw new UnprocessableDataException(
        'Solution result contains duplicate or unexpected testcase IDs'
      )
    }

    if (
      msg.toolResult &&
      (msg.toolResult.requestedCount !== requestedIds.length ||
        msg.toolResult.generatedCount !== successfulIds.length)
    ) {
      throw new UnprocessableDataException(
        'Solution result counts do not match its request'
      )
    }

    const isSuccess = msg.resultCode === 0

    if (
      isSuccess &&
      (successfulIds.length !== requestedIds.length || failedIds.length !== 0)
    ) {
      throw new UnprocessableDataException(
        'Successful solution result must include every requested testcase'
      )
    }

    const problemId = request.problemId

    // 부분 실패해도 실제 저장에 성공한 OUT 파일은 등록합니다.
    const testFileData: Prisma.MandeuldangTestFileCreateManyInput[] =
      await Promise.all(
        successfulIds.map(async (testcaseId) => {
          const baseName = String(testcaseId)
          const fileName = `${baseName}.out`
          const filePath = `${problemId}/${fileName}`
          const fileSize = await this.storageService.getObjectSize(
            filePath,
            'testcase'
          )

          return {
            problemId,
            baseName,
            fileName,
            filePath,
            fileType: TestFileType.OUT,
            fileSize: BigInt(fileSize)
          }
        })
      )

    await this.prisma.$transaction(async (tx) => {
      // 동일 결과가 중복 처리되는 것을 방지합니다.
      // 이후 파일 등록이 실패하면 이 변경도 함께 롤백됩니다.
      const claimed = await tx.mandeuldangRunRequest.updateMany({
        where: {
          id: requestId,
          status: {
            in: [MandeuldangRunStatus.Pending, MandeuldangRunStatus.Running]
          }
        },
        data: {
          status: isSuccess
            ? MandeuldangRunStatus.Success
            : MandeuldangRunStatus.Failed,
          resultCode: msg.resultCode,
          completedAt: new Date()
        }
      })

      if (claimed.count === 0) {
        return
      }

      // 요청 이후 입력이 교체됐다면 이전 입력의 결과를 등록하지 않습니다.
      const currentInputs = await tx.mandeuldangTestFile.findMany({
        where: {
          problemId,
          fileType: TestFileType.IN,
          baseName: {
            in: requestedIds.map(String)
          }
        },
        select: {
          baseName: true,
          filePath: true
        }
      })

      const currentIds = new Set(
        currentInputs
          .filter(
            (file) => file.filePath === `${problemId}/${file.baseName}.in`
          )
          .map((file) => file.baseName)
      )

      if (requestedIds.some((id) => !currentIds.has(String(id)))) {
        await tx.mandeuldangRunRequest.update({
          where: { id: requestId },
          data: { status: MandeuldangRunStatus.Failed }
        })
        return
      }

      if (testFileData.length > 0) {
        // 성공한 대상의 OUT만 교체합니다. IN은 유지합니다.
        await tx.mandeuldangTestFile.deleteMany({
          where: {
            problemId,
            fileType: TestFileType.OUT,
            baseName: {
              in: successfulIds.map(String)
            }
          }
        })

        await tx.mandeuldangTestFile.createMany({
          data: testFileData
        })
      }
    })
  }
}
