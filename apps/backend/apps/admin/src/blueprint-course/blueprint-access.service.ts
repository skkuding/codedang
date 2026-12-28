import { Injectable } from '@nestjs/common'
import type { AuthenticatedUser } from '@libs/auth'
import {
  EntityNotExistException,
  ForbiddenAccessException
} from '@libs/exception'
import { PrismaService } from '@libs/prisma'

/**
 * Authorizes access to blueprint features.
 *
 * A blueprint has no groupId and cannot use GroupLeaderGuard, so blueprint
 * resolvers apply `@UseDisableAdminGuard()` and authorize with this service.
 */
@Injectable()
export class BlueprintAccessService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * @throws EntityNotExistException - The user does not exist.
   * @throws ForbiddenAccessException - The user cannot create courses.
   */
  async assertCanCreateCourse(userId: number): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { canCreateCourse: true }
    })
    if (!user) {
      throw new EntityNotExistException('User')
    }
    if (!user.canCreateCourse) {
      throw new ForbiddenAccessException('No Access to create course')
    }
  }

  /**
   * A blueprint leader is any of the following:
   * - Admin or SuperAdmin, as in GroupLeaderGuard
   * - The blueprint creator, so that a blueprint without sections can be managed
   * - A group leader of any section in the blueprint
   *
   * @throws EntityNotExistException - The blueprint does not exist.
   */
  async isBlueprintLeader(
    user: AuthenticatedUser,
    blueprintCourseId: number
  ): Promise<boolean> {
    const blueprintCourse = await this.prisma.blueprintCourse.findUnique({
      where: { id: blueprintCourseId },
      select: {
        createdById: true,
        courseInfo: {
          where: {
            group: {
              userGroup: { some: { userId: user.id, isGroupLeader: true } }
            }
          },
          select: { groupId: true },
          take: 1
        }
      }
    })
    if (!blueprintCourse) {
      throw new EntityNotExistException('BlueprintCourse')
    }

    return (
      user.isAdmin() ||
      user.isSuperAdmin() ||
      blueprintCourse.createdById === user.id ||
      blueprintCourse.courseInfo.length > 0
    )
  }

  /**
   * @throws EntityNotExistException - The blueprint does not exist.
   * @throws ForbiddenAccessException - The user is not a blueprint leader.
   */
  async assertBlueprintLeader(
    user: AuthenticatedUser,
    blueprintCourseId: number
  ): Promise<void> {
    if (!(await this.isBlueprintLeader(user, blueprintCourseId))) {
      throw new ForbiddenAccessException(
        'Only blueprint leader can access this blueprint'
      )
    }
  }
}
