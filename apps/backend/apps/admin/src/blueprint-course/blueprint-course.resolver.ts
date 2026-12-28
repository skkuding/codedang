import { Args, Context, Int, Mutation, Query, Resolver } from '@nestjs/graphql'
import { AuthenticatedRequest, UseDisableAdminGuard } from '@libs/auth'
import { BlueprintCourseService } from './blueprint-course.service'
import {
  BlueprintCourseInput,
  UpdateBlueprintCourseInput
} from './model/blueprint-course.input'
import {
  BlueprintCourseDetailOutput,
  BlueprintCourseListItemOutput,
  BlueprintCourseOutput
} from './model/blueprint-course.output'

@Resolver(() => BlueprintCourseOutput)
export class BlueprintCourseResolver {
  constructor(
    private readonly blueprintCourseService: BlueprintCourseService
  ) {}

  @Mutation(() => BlueprintCourseOutput)
  @UseDisableAdminGuard()
  async createBlueprintCourse(
    @Context('req') req: AuthenticatedRequest,
    @Args('input') input: BlueprintCourseInput
  ) {
    return await this.blueprintCourseService.createBlueprintCourse(
      input,
      req.user
    )
  }

  /**
   * @return Blueprint courses created or led by the authenticated user.
   */
  @Query(() => [BlueprintCourseListItemOutput])
  @UseDisableAdminGuard()
  async getBlueprintCourses(@Context('req') req: AuthenticatedRequest) {
    return await this.blueprintCourseService.getBlueprintCourses(req.user.id)
  }

  /**
   * @return details for a Blueprint course accessible to the user.
   */
  @Query(() => BlueprintCourseDetailOutput)
  @UseDisableAdminGuard()
  async getBlueprintCourse(
    @Context('req') req: AuthenticatedRequest,
    @Args('blueprintCourseId', { type: () => Int })
    blueprintCourseId: number
  ) {
    return await this.blueprintCourseService.getBlueprintCourse(
      blueprintCourseId,
      req.user
    )
  }

  /**
   * @return the updated Blueprint course.
   */
  @Mutation(() => BlueprintCourseOutput)
  @UseDisableAdminGuard()
  async updateBlueprintCourse(
    @Context('req') req: AuthenticatedRequest,
    @Args('blueprintCourseId', { type: () => Int })
    blueprintCourseId: number,
    @Args('input') input: UpdateBlueprintCourseInput
  ) {
    return await this.blueprintCourseService.updateBlueprintCourse(
      blueprintCourseId,
      input,
      req.user
    )
  }

  /**
   * @return the deleted Blueprint course.
   */
  @Mutation(() => BlueprintCourseOutput)
  @UseDisableAdminGuard()
  async deleteBlueprintCourse(
    @Context('req') req: AuthenticatedRequest,
    @Args('blueprintCourseId', { type: () => Int })
    blueprintCourseId: number
  ) {
    return await this.blueprintCourseService.deleteBlueprintCourse(
      blueprintCourseId,
      req.user
    )
  }
}
