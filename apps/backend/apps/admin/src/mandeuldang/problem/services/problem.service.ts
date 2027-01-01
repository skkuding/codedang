import { ForbiddenException, Injectable } from '@nestjs/common'
import {
  CollaboratorRole,
  CollaboratorStatus,
  ProblemCreationMode,
  ProblemStatus,
  Role
} from '@prisma/client'
import { MAX_DATE, MIN_DATE } from '@libs/constants'
import {
  EntityNotExistException,
  ForbiddenAccessException,
  UnprocessableDataException
} from '@libs/exception'
import { PrismaService } from '@libs/prisma'
import { StorageService } from '@libs/storage'
import type {
  CreateMandeuldangProblemInput,
  UpdateMandeuldangProblemInput
} from '../model/problem.input'
import type { MandeuldangProblemOutput } from '../model/problem.output'
import { PublishCheckService } from './publish-check.service'

/** 목록 조회 `take`에 허용하는 최대값. 클라이언트가 과도하게 큰 값을 요청해 한 번에 큰
 *  결과셋을 조회해서 생기는 문제 방지를 위해 추가하였다. */
const MAX_TAKE = 100

/** 목록/상세 조회 모두에서 재사용하는, "요청자의 협업 역할" 계산 로직. */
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
): `${CollaboratorRole}` | null => {
  // Owner는 항상 Owner 권한을 갖는다 — MandeuldangCollaborator에 Owner 행이 아직
  // 없더라도(협업자 등록은 다른 작업에서 다룬다) createdById로 대체 판단한다.
  if (problem.createdById === userId) {
    return CollaboratorRole.Owner
  }
  const myCollaborator = problem.mandeuldangCollaborators.find(
    (collaborator) => collaborator.userId === userId
  )
  // 승인(Approved)되지 않은 협업자(Pending/Rejected)에게는 role을 노출하지 않는다 —
  // Published 문제는 누구나 조회 가능하므로, status를 보지 않으면 거절 혹은 대기 중인
  // 사용자에게도 Editor/Reviewer 권한이 있는 것처럼 보일 수 있다.
  return myCollaborator?.status === CollaboratorStatus.Approved
    ? myCollaborator.role
    : null
}

@Injectable()
export class MandeuldangProblemService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publishCheckService: PublishCheckService,
    private readonly storageService: StorageService
  ) {}

  /**
   * 내가 만든(Owner인) 만들당 문제 목록. 기본적으로 상태와 무관하게 전부 보여준다.
   * "management -> 내가 만든 문제" 화면용. `status`를 넘기면 그 상태로만 좁혀 조회한다.
   */
  async getMyProblems(
    userId: number,
    cursor: number | null,
    take: number,
    status?: ProblemStatus
  ): Promise<MandeuldangProblemOutput[]> {
    const paginator = this.prisma.getPaginator(cursor)
    const problems = await this.prisma.problem.findMany({
      ...paginator,
      take: Math.max(1, Math.min(take, MAX_TAKE)),
      where: {
        creationMode: ProblemCreationMode.Mandeuldang,
        createdById: userId,
        ...(status && { status })
      },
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

  /**
   * 제작 중인(기본적으로 아직 발행되지 않은) 만들당 문제 목록.
   * Owner이거나 승인된(Approved) Collaborator로 참여 중인 문제를 모두 포함한다 —
   * "내가 만든 문제"보다 넓은 범위다. "management -> 제작 중인 문제" 화면용.
   * `status`를 넘기면 "Published가 아님" 대신 그 상태로만(Draft만, Ready만) 좁혀 조회한다.
   */
  async getInProgressProblems(
    userId: number,
    cursor: number | null,
    take: number,
    status?: ProblemStatus
  ): Promise<MandeuldangProblemOutput[]> {
    const paginator = this.prisma.getPaginator(cursor)
    const problems = await this.prisma.problem.findMany({
      ...paginator,
      take: Math.max(1, Math.min(take, MAX_TAKE)),
      where: {
        creationMode: ProblemCreationMode.Mandeuldang,
        status: status ?? { not: ProblemStatus.Published },
        OR: [
          { createdById: userId },
          {
            mandeuldangCollaborators: {
              some: { userId, status: CollaboratorStatus.Approved }
            }
          }
        ]
      },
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

  /**
   * 문제 ID로 상세 조회. Statement, 발행 가능 여부, Solution/Tool/TestFile 목록,
   * Collaborator 목록, 요청자의 역할을 한 번에 반환한다.
   *
   * 접근 권한: Published 문제는 (기존 Problem API와 동등하게) 누구나 조회 가능하다.
   * 그 외(Draft/Ready)는 Owner·승인된 Collaborator·Admin/SuperAdmin만 조회할 수 있다.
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

    const isVisible =
      problem.status === ProblemStatus.Published ||
      isOwner ||
      isApprovedCollaborator ||
      hasPrivilege

    if (!isVisible) {
      throw new ForbiddenAccessException(
        'Only the owner, an approved collaborator, or an admin can access a problem that is not yet published'
      )
    }

    const { canPublish, missing } = await this.publishCheckService.check(
      problem.id
    )

    return {
      ...problem,
      myRole: resolveMyRole(problem, userId),
      testFileCount: problem.mandeuldangTestFiles.length,
      canPublish,
      missingForPublish: missing
    }
  }

  /**
   * input에 따른 문제 수정.
   * 수정된 문제를 반환한다.
   *
   * 접근 권한: Owner 또는 Editor만 수정할 수 있다.
   */
  async updateProblem(input: UpdateMandeuldangProblemInput, userId: number) {
    const { id, title, languages, ...rest } = input

    const problem = await this.prisma.problem.findUnique({
      where: { id }
    })

    if (!problem || problem.creationMode !== ProblemCreationMode.Mandeuldang) {
      throw new EntityNotExistException('MandeuldangProblem')
    }

    // 수정 권한이 있는지 확인 (Owner, Editor만 가능)
    const isOwner = problem.createdById === userId
    const collaborator = await this.prisma.mandeuldangCollaborator.findUnique({
      // eslint-disable-next-line @typescript-eslint/naming-convention
      where: { problemId_userId: { problemId: id, userId } }
    })
    const isApprovedEditor =
      collaborator?.status === CollaboratorStatus.Approved &&
      (collaborator.role === CollaboratorRole.Editor ||
        collaborator.role === CollaboratorRole.Owner)
    if (!isOwner && !isApprovedEditor) {
      throw new ForbiddenAccessException('Only Owner or Editor can edit')
    }

    // 제목은 빈 문자열일 수 없다.
    let normalizedTitle: string | undefined
    if (title !== undefined) {
      if (title === null) {
        throw new UnprocessableDataException('Title cannot be empty')
      }
      normalizedTitle = title.trim()
      if (!normalizedTitle) {
        throw new UnprocessableDataException('Title cannot be empty')
      }
    }

    // 시간 제한과 메모리 제한은 양수여야 한다.
    if (input.timeLimit != null && input.timeLimit <= 0) {
      throw new UnprocessableDataException(
        'Time limit must be greater than zero'
      )
    }

    if (input.memoryLimit != null && input.memoryLimit <= 0) {
      throw new UnprocessableDataException(
        'Memory limit must be greater than zero'
      )
    }

    const data = {
      ...rest,
      ...(languages != null && { languages }),
      ...(normalizedTitle !== undefined && { title: normalizedTitle })
    }

    return await this.prisma.$transaction(async (tx) => {
      const updated = await tx.problem.update({
        where: { id },
        data
      })

      const { canPublish } = await this.publishCheckService.check(
        problem.id,
        tx
      )

      // publish 상태인 문제인 경우 조건 만족시에만 저장 가능
      if (updated.status === ProblemStatus.Published) {
        if (!canPublish) {
          throw new UnprocessableDataException(
            'Edits that break publishing requirements cannot be saved.'
          )
        }
        return updated
      }

      // draft 상태인 문제인 경우 조건 만족시 draft->ready로 자동 승격
      // ready 상태인 문제인 경우 조건 불만족시 ready->draft로 자동 승격
      const nextStatus = canPublish ? ProblemStatus.Ready : ProblemStatus.Draft
      if (nextStatus !== updated.status) {
        return await tx.problem.update({
          where: { id: problem.id },
          data: { status: nextStatus }
        })
      }
      return updated
    })
  }

  /**
   * 문제 id로 문제 발행. 발행 조건을 확인한 후 상태를 published로 전환한다.
   * 발행된 문제를 반환한다.
   *
   * 접근 권한: Owner만 발행할 수 있다.
   */
  async publishProblem(problemId: number, userId: number) {
    const problem = await this.prisma.problem.findUnique({
      where: { id: problemId }
    })

    if (!problem || problem.creationMode !== ProblemCreationMode.Mandeuldang) {
      throw new EntityNotExistException('MandeuldangProblem')
    }

    // 발행 권한이 있는지 확인 (Owner만 가능)
    const isOwner = problem.createdById === userId
    const collaborator = await this.prisma.mandeuldangCollaborator.findUnique({
      // eslint-disable-next-line @typescript-eslint/naming-convention
      where: { problemId_userId: { problemId, userId } }
    })
    const isApprovedOwner =
      collaborator?.status === CollaboratorStatus.Approved &&
      collaborator.role === CollaboratorRole.Owner
    if (!isOwner && !isApprovedOwner) {
      throw new ForbiddenAccessException('Only Owner can publish a problem')
    }

    return await this.prisma.$transaction(async (tx) => {
      const { canPublish, missing } = await this.publishCheckService.check(
        problem.id,
        tx
      )
      if (!canPublish) {
        throw new UnprocessableDataException(
          `Cannot publish: missing ${missing.join(', ')}`
        )
      }

      const result = await tx.problem.updateMany({
        where: { id: problem.id, status: ProblemStatus.Ready },
        data: { status: ProblemStatus.Published }
      })
      if (result.count === 0) {
        throw new UnprocessableDataException(
          'Only a Ready problem can be published'
        )
      }

      // 생성 시 비공개(MAX_DATE)였다면 발행과 함께 공개로 전환한다.
      // 대회 등에서 설정된 visibleLockTime은 보존한다.
      await tx.problem.updateMany({
        where: { id: problem.id, visibleLockTime: MAX_DATE },
        data: { visibleLockTime: MIN_DATE }
      })

      return await tx.problem.findUniqueOrThrow({ where: { id: problem.id } })
    })
  }

  /**
   * 만들당 문제를 새로 생성한다.
   * 생성된 문제는 Draft 상태이며, 생성자는 Approved 상태의 Owner Collaborator로 등록된다.
   */
  async createProblem(
    input: CreateMandeuldangProblemInput,
    userId: number
  ): Promise<MandeuldangProblemOutput> {
    const { title, languages, ...data } = input

    // 제목은 빈 문자열일 수 없다.
    const normalizedTitle = title.trim()
    if (!normalizedTitle) {
      throw new UnprocessableDataException('Title cannot be empty')
    }

    // 시간 제한과 메모리 제한은 양수여야 한다.
    if (input.timeLimit != null && input.timeLimit <= 0) {
      throw new UnprocessableDataException(
        'Time limit must be greater than zero'
      )
    }

    if (input.memoryLimit != null && input.memoryLimit <= 0) {
      throw new UnprocessableDataException(
        'Memory limit must be greater than zero'
      )
    }

    const problem = await this.prisma.problem.create({
      data: {
        ...data,
        title: normalizedTitle,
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

  /**
   * 만들당 문제를 삭제한다.
   * Mandeuldang 모드의 문제만 삭제할 수 있으며,
   * 해당 문제의 Owner만 삭제할 수 있다.
   */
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

    // 해당 문제의 Owner만 삭제할 수 있다.
    if (problem.mandeuldangCollaborators.length === 0) {
      throw new ForbiddenException('Only the owner can delete this problem')
    }

    // Disable attachment deletion until the file deletion policy is defined.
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
}
