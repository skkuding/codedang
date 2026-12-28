import { BadRequestException, Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { AuthenticatedUser } from '@libs/auth'
import {
  ConflictFoundException,
  EntityNotExistException
} from '@libs/exception'
import { PrismaService } from '@libs/prisma'
import { BlueprintAccessService } from './blueprint-access.service'
import type {
  BlueprintCourseInput,
  UpdateBlueprintCourseInput
} from './model/blueprint-course.input'

/**
 * Fields synced one way from a blueprint to the CourseInfo of all its sections.
 * courseTitle is excluded because only the blueprint stores it.
 */
const SECTION_COMMON_FIELDS = [
  'courseNum',
  'semester',
  'week',
  'professor',
  'email',
  'website',
  'office',
  'phoneNum'
] as const

/**
 * Drops only undefined fields. null is kept because it clears the value.
 */
const pickProvided = <T extends object, K extends keyof T>(
  source: T,
  keys: readonly K[]
): Partial<Pick<T, K>> => {
  const picked: Partial<Pick<T, K>> = {}
  for (const key of keys) {
    if (source[key] !== undefined) {
      picked[key] = source[key]
    }
  }
  return picked
}

@Injectable()
export class BlueprintCourseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blueprintAccessService: BlueprintAccessService
  ) {}

  /**
   * Creates a blueprint course without any sections.
   *
   * @throws EntityNotExistException - The user does not exist.
   * @throws ForbiddenAccessException - The user cannot create courses.
   */
  async createBlueprintCourse(
    input: BlueprintCourseInput,
    user: AuthenticatedUser
  ) {
    await this.blueprintAccessService.assertCanCreateCourse(user.id)

    return await this.prisma.blueprintCourse.create({
      data: {
        courseTitle: input.courseTitle,
        courseNum: input.courseNum,
        semester: input.semester,
        week: input.week,
        professor: input.professor,
        email: input.email,
        website: input.website,
        office: input.office,
        phoneNum: input.phoneNum,
        createdById: user.id
      }
    })
  }

  /**
   * @return Blueprint courses created or led by the user,
   * including all sections and their member counts.
   */
  async getBlueprintCourses(userId: number) {
    const blueprintCourses = await this.prisma.blueprintCourse.findMany({
      where: {
        OR: [
          { createdById: userId },
          {
            courseInfo: {
              some: {
                group: {
                  userGroup: {
                    some: { userId, isGroupLeader: true }
                  }
                }
              }
            }
          }
        ]
      },
      orderBy: { id: 'desc' },
      select: {
        id: true,
        courseTitle: true,
        courseNum: true,
        semester: true,
        courseInfo: {
          orderBy: { classNum: 'asc' },
          select: {
            group: {
              include: {
                courseInfo: true,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                _count: {
                  select: { userGroup: true }
                }
              }
            }
          }
        }
      }
    })

    return blueprintCourses.map(({ courseInfo, ...blueprintCourse }) => ({
      ...blueprintCourse,
      sections: courseInfo.map(({ group }) => ({
        ...group,
        memberNum: group._count.userGroup
      }))
    }))
  }

  /**
   * @return detailed Blueprint course information and all sections.
   *
   * @throws EntityNotExistException - The Blueprint course does not exist.
   * @throws ForbiddenAccessException - The user cannot access the course.
   */
  async getBlueprintCourse(blueprintCourseId: number, user: AuthenticatedUser) {
    await this.blueprintAccessService.assertBlueprintLeader(
      user,
      blueprintCourseId
    )

    const blueprintCourse = await this.prisma.blueprintCourse.findUnique({
      where: { id: blueprintCourseId },
      include: {
        courseInfo: {
          orderBy: { classNum: 'asc' },
          select: {
            group: {
              include: {
                courseInfo: true,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                _count: {
                  select: { userGroup: true }
                }
              }
            }
          }
        }
      }
    })

    if (!blueprintCourse) {
      throw new EntityNotExistException('BlueprintCourse')
    }

    const { courseInfo, ...details } = blueprintCourse

    return {
      ...details,
      sections: courseInfo.map(({ group }) => ({
        ...group,
        memberNum: group._count.userGroup
      }))
    }
  }

  /**
   * Updates a blueprint course and syncs the provided common fields to all its sections.
   *
   * The blueprint is updated first to lock its row before course_info is updated.
   *
   * @throws BadRequestException - No field is provided.
   * @throws EntityNotExistException - The blueprint does not exist.
   * @throws ForbiddenAccessException - The user is not a blueprint leader.
   */
  async updateBlueprintCourse(
    blueprintCourseId: number,
    input: UpdateBlueprintCourseInput,
    user: AuthenticatedUser
  ) {
    const sectionData = pickProvided(input, SECTION_COMMON_FIELDS)
    const blueprintData = {
      ...pickProvided(input, ['courseTitle'] as const),
      ...sectionData
    }
    if (Object.keys(blueprintData).length === 0) {
      throw new BadRequestException('At least one field must be provided')
    }

    await this.blueprintAccessService.assertBlueprintLeader(
      user,
      blueprintCourseId
    )

    const updateBlueprint = this.prisma.blueprintCourse.update({
      where: { id: blueprintCourseId },
      data: blueprintData
    })

    if (Object.keys(sectionData).length === 0) {
      return await updateBlueprint
    }

    const [updated] = await this.prisma.$transaction([
      updateBlueprint,
      this.prisma.courseInfo.updateMany({
        where: { blueprintCourseId },
        data: sectionData
      })
    ])
    return updated
  }

  /**
   * Section이 없는 Blueprint 강좌를 삭제합니다.
   *
   * - Section이 하나라도 있으면 삭제하지 않습니다. Section은 기존 강좌 삭제로 먼저 지워야 합니다.
   * - BlueprintAssignment와 BlueprintAssignmentProblem은 FK CASCADE로 함께 삭제됩니다.
   * - 확인 이후 Section이 동시에 생성되면 course_info FK(RESTRICT)가 삭제를 막습니다.
   *   이때 Section이 실제로 있는지 다시 확인해 409로 바꾸고, 다른 FK 오류는 그대로 전달합니다.
   *
   * @returns 삭제된 Blueprint 강좌
   * @throws EntityNotExistException - Blueprint가 존재하지 않는 경우
   * @throws ForbiddenAccessException - Blueprint leader가 아닌 경우
   * @throws ConflictFoundException - Blueprint에 Section이 있는 경우
   */
  async deleteBlueprintCourse(
    blueprintCourseId: number,
    user: AuthenticatedUser
  ) {
    await this.blueprintAccessService.assertBlueprintLeader(
      user,
      blueprintCourseId
    )
    await this.assertNoSection(blueprintCourseId)

    try {
      return await this.prisma.blueprintCourse.delete({
        where: { id: blueprintCourseId }
      })
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003'
      ) {
        await this.assertNoSection(blueprintCourseId)
      }
      throw error
    }
  }

  private async assertNoSection(blueprintCourseId: number) {
    const sectionCount = await this.prisma.courseInfo.count({
      where: { blueprintCourseId }
    })
    if (sectionCount > 0) {
      throw new ConflictFoundException(
        'Cannot delete a blueprint course that has sections'
      )
    }
  }
}
