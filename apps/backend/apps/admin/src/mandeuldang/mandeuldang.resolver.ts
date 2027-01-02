import { Args, Context, Int, Mutation, Query, Resolver } from '@nestjs/graphql'
import { UseDisableAdminGuard, type AuthenticatedRequest } from '@libs/auth'
import { CursorValidationPipe } from '@libs/pipe'
import { ToolType } from '@admin/@generated'
import {
  MandeuldangProblem,
  MandeuldangRunRequest,
  MandeuldangTool
} from '@admin/@generated'
import { MandeuldangService } from './mandeuldang.service'
import { MandeuldangRunRequestOutput } from './model/mandeuldang-run-request.output'
import { UploadMandeuldangToolInput } from './model/mandeuldang-tool.input'

@Resolver(() => MandeuldangProblem)
@UseDisableAdminGuard()
export class MandeuldangResolver {
  constructor(private readonly mandeuldangService: MandeuldangService) {}

  @Query(() => [MandeuldangRunRequestOutput])
  async getMandeuldangRunRequests(
    @Context('req') req: AuthenticatedRequest,
    @Args('problemId', { type: () => Int }) problemId: number,
    @Args('toolType', { type: () => ToolType, nullable: true })
    toolType: ToolType | null,
    @Args('cursor', { type: () => Int, nullable: true }, CursorValidationPipe)
    cursor: number | null,
    @Args('take', { type: () => Int, defaultValue: 10 }) take: number
  ) {
    return this.mandeuldangService.getRunRequests(
      problemId,
      req.user.id,
      req.user.role,
      toolType,
      cursor,
      take
    )
  }

  @Mutation(() => MandeuldangTool)
  async uploadMandeuldangTool(
    @Context('req') req: AuthenticatedRequest,
    @Args('input') input: UploadMandeuldangToolInput
  ) {
    const file = await input.file
    return this.mandeuldangService.uploadMandeuldangTool(
      input.problemId,
      input.toolType,
      file,
      req.user.id,
      req.user.role
    )
  }

  @Mutation(() => MandeuldangTool)
  async deleteMandeuldangTool(
    @Context('req') req: AuthenticatedRequest,
    @Args('problemId', { type: () => Int }) problemId: number,
    @Args('toolType', { type: () => ToolType }) toolType: ToolType
  ) {
    return this.mandeuldangService.deleteMandeuldangTool(
      problemId,
      toolType,
      req.user.id,
      req.user.role
    )
  }

  @Mutation(() => MandeuldangRunRequest)
  async runGenerator(
    @Context('req') req: AuthenticatedRequest,
    @Args('problemId', { type: () => Int }) problemId: number,
    @Args('generatorArgs', { type: () => [String] }) generatorArgs: string[],
    @Args('testcaseCount', { type: () => Int }) testcaseCount: number
  ) {
    return this.mandeuldangService.runGenerator(
      problemId,
      req.user.id,
      req.user.role,
      generatorArgs,
      testcaseCount
    )
  }

  @Mutation(() => MandeuldangRunRequest)
  async runValidator(
    @Context('req') req: AuthenticatedRequest,
    @Args('problemId', { type: () => Int }) problemId: number
  ) {
    return this.mandeuldangService.runValidator(
      problemId,
      req.user.id,
      req.user.role
    )
  }
}
