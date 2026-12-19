import {
  BadRequestException,
  type CanActivate,
  type ExecutionContext,
  Injectable
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { type GqlContextType, GqlExecutionContext } from '@nestjs/graphql'
import type { AuthenticatedRequest } from '../authenticated-request.interface'
import { GROUP_ID_FROM_PATH_KEY } from '../guard.decorator'
import { RolesService } from './roles.service'

/**
 * Group ID는 1 이상의 정수라는 Codedang의 ID 정책(GroupIDPipe와 동일)에,
 * group.id 컬럼(PostgreSQL SERIAL = INT4)이 저장할 수 있는 최댓값을 상한으로 더합니다.
 * SERIAL 자체가 양수를 강제하지는 않으므로 하한은 DB가 아닌 애플리케이션 정책입니다.
 */
const MAX_GROUP_ID = 2_147_483_647

@Injectable()
export class GroupMemberGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly service: RolesService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    let request: AuthenticatedRequest
    let groupId: number | null
    if (context.getType<GqlContextType>() === 'graphql') {
      request = GqlExecutionContext.create(context).getContext().req
      groupId = parseInt(
        context
          .getArgs()
          .find((arg) => typeof arg === 'object' && 'groupId' in arg)
          ?.groupId ?? 0
      )
    } else {
      request = context.switchToHttp().getRequest()
      const isGroupIdFromPath = this.reflector.getAllAndOverride<boolean>(
        GROUP_ID_FROM_PATH_KEY,
        [context.getHandler(), context.getClass()]
      )
      if (isGroupIdFromPath) {
        // query는 무시하며, 잘못된 값은 Prisma 조회와 Admin 예외 처리 이전에 거부합니다.
        groupId = parsePathGroupId(request.params.groupId)
      } else {
        groupId = !request.query.groupId
          ? null
          : parseInt(request.query.groupId as string)
      }
    }

    // Public
    if (groupId === null) {
      return true
    }

    const user = request.user
    if (!user.role) {
      const userRole = (await this.service.getUserRole(user.id)).role
      user.role = userRole
    }
    if (user.isAdmin() || user.isSuperAdmin()) {
      return true
    }

    const userGroup = await this.service.getUserGroup(user.id, groupId)
    if (userGroup) {
      return true
    }
    return false
  }
}

/**
 * 숫자로만 이루어진 1 ~ MAX_GROUP_ID 범위의 값만 허용합니다(선행 0 허용).
 * 통과한 값은 GroupIDPipe의 parseInt 결과와 항상 같으므로
 * Guard와 Controller가 같은 Group ID를 사용합니다.
 */
const parsePathGroupId = (value: unknown): number => {
  const id =
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  if (!(id >= 1 && id <= MAX_GROUP_ID)) {
    throw new BadRequestException('Group ID must be a positive 32-bit integer')
  }
  return id
}
