import { Injectable } from '@nestjs/common'
import type { Prisma, Problem } from '@prisma/client'
import { PrismaService } from '@libs/prisma'

type Client = PrismaService | Prisma.TransactionClient

const REQUIRED_STATEMENT_FIELDS = [
  'title',
  'description',
  'inputDescription',
  'outputDescription',
  'timeLimit',
  'memoryLimit',
  'difficulty'
] satisfies (keyof Problem)[]

@Injectable()
export class PublishCheckService {
  constructor(private readonly prisma: PrismaService) {}

  async check(problemId: number, client: Client = this.prisma) {
    const problem = await client.problem.findUniqueOrThrow({
      where: { id: problemId },
      include: {
        mandeuldangSolution: true,
        mandeuldangTestFiles: { select: { id: true } }
      }
    })

    const missing: string[] = []

    const statementComplete =
      REQUIRED_STATEMENT_FIELDS.every((field) => {
        const value = problem[field]
        return typeof value === 'string' ? value.trim() !== '' : value !== null
      }) &&
      problem.languages.length > 0 &&
      (problem.timeLimit ?? 0) > 0 &&
      (problem.memoryLimit ?? 0) > 0
    if (!statementComplete) missing.push('STATEMENT')

    if (!problem.mandeuldangSolution) missing.push('SOLUTION')

    if (problem.mandeuldangTestFiles.length === 0) missing.push('TEST_FILES')

    return { canPublish: missing.length === 0, missing }
  }
}
