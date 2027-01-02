import { ForbiddenException, Injectable } from '@nestjs/common'
import {
  CollaboratorRole,
  CollaboratorStatus,
  Prisma,
  ProblemCreationMode,
  ProblemStatus,
  Role
} from '@prisma/client'
import { MAX_DATE } from '@libs/constants'
import {
  EntityNotExistException,
  ForbiddenAccessException
} from '@libs/exception'
import { PrismaService } from '@libs/prisma'
import { StorageService } from '@libs/storage'
import type { CreateMandeuldangProblemInput } from '../model/problem.input'
import type { MandeuldangProblemOutput } from '../model/problem.output'

/** Upper bound for `take` in list queries. */
const MAX_TAKE = 100

/**
 * Resolves the requester's collaboration role on a problem.
 *
 * @param problem Problem with its creator ID and collaborators
 * @param {number} userId ID of the requester
 * @returns Owner for the creator, the assigned role for an approved collaborator, otherwise null
 */
const resolveMyRole = (
  problem: {
    createdById: number | null
    mandeuldangCollaborators: Array<{
      userId: number
      role: CollaboratorRole
      status: CollaboratorStatus
    }>
  },
  userId: number
): CollaboratorRole | null => {
  if (problem.createdById === userId) {
    return CollaboratorRole.Owner
  }
  const myCollaborator = problem.mandeuldangCollaborators.find(
    (collaborator) => collaborator.userId === userId
  )
  return myCollaborator?.status === CollaboratorStatus.Approved
    ? myCollaborator.role
    : null
}

@Injectable()
export class MandeuldangProblemService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService
  ) {}
  /**
   * Returns Mandeuldang problems created by the given user, regardless of status.
   * Narrows to a single status when `status` is given.
   *
   * @param {number} userId ID of the owner
   * @param {number | null} cursor ID of the last problem on the previous page, or null for the first page
   * @param {number} take Number of problems to return, clamped to 1-100
   * @param {ProblemStatus} [status] Status to filter by
   * @returns Problems with the requester's role, most recently updated first
   */
  async getProblemsByOwner(
    userId: number,
    cursor: number | null,
    take: number,
    status?: ProblemStatus
  ): Promise<MandeuldangProblemOutput[]> {
    return await this.findMandeuldangProblems(userId, cursor, take, {
      createdById: userId,
      ...(status && { status })
    })
  }

  /**
   * Returns unpublished Mandeuldang problems the user owns or collaborates on
   * as an approved collaborator. Narrows to a single status when `status` is given.
   *
   * @param {number} userId ID of the requester
   * @param {number | null} cursor ID of the last problem on the previous page, or null for the first page
   * @param {number} take Number of problems to return, clamped to 1-100
   * @param {ProblemStatus} [status] Status to filter by, replacing the default unpublished filter
   * @returns Problems with the requester's role, most recently updated first
   */
  async getInProgressProblems(
    userId: number,
    cursor: number | null,
    take: number,
    status?: ProblemStatus
  ): Promise<MandeuldangProblemOutput[]> {
    return await this.findMandeuldangProblems(userId, cursor, take, {
      status: status ?? { not: ProblemStatus.Published },
      OR: [
        { createdById: userId },
        {
          mandeuldangCollaborators: {
            some: { userId, status: CollaboratorStatus.Approved }
          }
        }
      ]
    })
  }

  /**
   * Returns a Mandeuldang problem with its statement, publish readiness,
   * solution, tools, test files, collaborators, and the requester's role.
   *
   * Published problems are visible to everyone. Draft and Ready problems are
   * visible only to the owner, approved collaborators, and Admin/SuperAdmin.
   *
   * @param {number} id Problem ID
   * @param {number} userId ID of the requester
   * @param {Role} userRole Role of the requester
   * @returns The problem with its related data, the requester's role, and publish readiness
   * @throws {EntityNotExistException} if the problem does not exist or is not a Mandeuldang problem
   * @throws {ForbiddenAccessException} if the requester cannot access an unpublished problem
   */
  async getProblem(
    id: number,
    userId: number,
    userRole: Role
  ): Promise<MandeuldangProblemOutput> {
    const problem = await this.prisma.problem.findUnique({
      where: { id },
      include: {
        mandeuldangCollaborators: { include: { user: true } },
        mandeuldangSolution: true,
        mandeuldangTools: true,
        mandeuldangTestFiles: true
      }
    })

    if (!problem || problem.creationMode !== ProblemCreationMode.Mandeuldang) {
      throw new EntityNotExistException('MandeuldangProblem')
    }

    const myCollaborator = problem.mandeuldangCollaborators.find(
      (collaborator) => collaborator.userId === userId
    )
    const isOwner = problem.createdById === userId
    const isApprovedCollaborator =
      myCollaborator?.status === CollaboratorStatus.Approved
    const hasPrivilege = userRole === Role.Admin || userRole === Role.SuperAdmin

    const isPublished = problem.status === ProblemStatus.Published

    const isVisible =
      isPublished || isOwner || isApprovedCollaborator || hasPrivilege

    if (!isVisible) {
      throw new ForbiddenAccessException(
        'Only the owner, an approved collaborator, or an admin can access a problem that is not yet published'
      )
    }

    const testFileCount = problem.mandeuldangTestFiles.length
    const missingForPublish: string[] = []
    if (!problem.description) missingForPublish.push('STATEMENT')
    if (!problem.mandeuldangSolution) missingForPublish.push('SOLUTION')
    if (testFileCount === 0) missingForPublish.push('TEST_FILES')

    return {
      ...problem,
      myRole: resolveMyRole(problem, userId),
      testFileCount,
      canPublish: missingForPublish.length === 0,
      missingForPublish
    }
  }

  async createProblem(
    input: CreateMandeuldangProblemInput,
    userId: number
  ): Promise<MandeuldangProblemOutput> {
    const { title, languages, ...data } = input

    const problem = await this.prisma.problem.create({
      data: {
        ...data,
        title: title.trim(),
        languages: languages ?? undefined,
        creationMode: ProblemCreationMode.Mandeuldang,
        status: ProblemStatus.Draft,
        createdById: userId,
        visibleLockTime: MAX_DATE,
        mandeuldangCollaborators: {
          create: {
            userId,
            role: CollaboratorRole.Owner,
            status: CollaboratorStatus.Approved
          }
        }
      },
      include: {
        mandeuldangCollaborators: true
      }
    })

    return {
      ...problem,
      myRole: CollaboratorRole.Owner,
      testFileCount: 0
    }
  }

  async deleteProblem(id: number, userId: number) {
    const problem = await this.prisma.problem.findFirstOrThrow({
      where: {
        id,
        creationMode: ProblemCreationMode.Mandeuldang
      },
      include: {
        mandeuldangCollaborators: {
          where: {
            userId,
            role: CollaboratorRole.Owner
          }
        }
      }
    })

    if (problem.mandeuldangCollaborators.length === 0) {
      throw new ForbiddenException('Only the owner can delete this problem')
    }

    // FIXME: Keep attachments until the file deletion policy is defined.
    /*
    // Problem description에 이미지가 포함되어 있다면 삭제
    const uuidImageFileNames = this.extractUUIDs(problem.description)

    if (uuidImageFileNames.length > 0) {
      await this.prisma.file.deleteMany({
        where: {
          filename: {
            in: uuidImageFileNames
          }
        }
      })

      const deleteFromS3Results = uuidImageFileNames.map((filename: string) => {
        return this.storageService.deleteFile(filename)
      })

      await Promise.all(deleteFromS3Results)
    }
    */

    return await this.prisma.problem.delete({
      where: { id }
    })
  }

  extractUUIDs(input: string | null) {
    if (!input) {
      return []
    }

    const uuidRegex =
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

    return input.match(uuidRegex) ?? []
  }

  private async findMandeuldangProblems(
    userId: number,
    cursor: number | null,
    take: number,
    where: Prisma.ProblemWhereInput
  ): Promise<MandeuldangProblemOutput[]> {
    const problems = await this.prisma.problem.findMany({
      ...this.prisma.getPaginator(cursor),
      take: Math.max(1, Math.min(take, MAX_TAKE)),
      where: { creationMode: ProblemCreationMode.Mandeuldang, ...where },
      include: {
        mandeuldangCollaborators: { where: { userId } }
      },
      orderBy: { updateTime: 'desc' }
    })
    return problems.map((problem) => ({
      ...problem,
      myRole: resolveMyRole(problem, userId)
    }))
  }
}
