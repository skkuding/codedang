import { Injectable } from '@nestjs/common'
import type { AuthenticatedUser } from '@libs/auth'
import { PrismaService } from '@libs/prisma'
import { BlueprintAccessService } from './blueprint-access.service'
import type { BlueprintCourseInput } from './model/blueprint-course.input'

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
}
