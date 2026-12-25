import { SetMetadata, UseGuards, applyDecorators } from '@nestjs/common'
import type { ContestRole } from '@prisma/client'
import { CONTEST_ROLES_KEY } from './roles/contest-roles.decorator'
import { ContestRolesGuard } from './roles/contest-roles.guard'
import { GroupLeaderGuard } from './roles/group-leader.guard'
import { ManagerGuard } from './roles/manager.guard'

export const AUTH_NOT_NEEDED_KEY = 'auth-not-needed'
export const AuthNotNeededIfPublic = () =>
  SetMetadata(AUTH_NOT_NEEDED_KEY, true)

export const USER_NULL_WHEN_AUTH_FAILED = 'user-null-when-auth-failed'
export const UserNullWhenAuthFailedIfPublic = () =>
  SetMetadata(USER_NULL_WHEN_AUTH_FAILED, true)

export const ADMIN_NOT_NEEDED_KEY = 'admin-not-needed'
export const UseDisableAdminGuard = () => {
  return applyDecorators(SetMetadata(ADMIN_NOT_NEEDED_KEY, true))
}

export const UseGroupLeaderGuard = () => {
  return applyDecorators(
    SetMetadata(ADMIN_NOT_NEEDED_KEY, true),
    UseGuards(GroupLeaderGuard)
  )
}

export const GROUP_LEADER_NOT_NEEDED_KEY = 'group-leader-not-needed'
export const UseDisableGroupLeaderGuard = () => {
  return applyDecorators(SetMetadata(GROUP_LEADER_NOT_NEEDED_KEY, true))
}

/**
 * GroupMemberGuard가 query의 groupId 대신 path parameter `:groupId`로
 * 멤버십을 검사하도록 지정합니다. Guard를 등록하지 않으며, 전역으로 등록된
 * GroupMemberGuard가 이 metadata를 읽습니다.
 */
export const GROUP_ID_FROM_PATH_KEY = 'group-id-from-path'
export const GroupIdFromPath = () => SetMetadata(GROUP_ID_FROM_PATH_KEY, true)

export const CONTEST_ROLES_DISABLE_KEY = 'contest-roles-not-needed'
export const UseContestRolesGuard = (role: ContestRole) => {
  return applyDecorators(
    SetMetadata(CONTEST_ROLES_KEY, role),
    SetMetadata(ADMIN_NOT_NEEDED_KEY, true),
    UseGuards(ContestRolesGuard)
  )
}
export const UseDisableContestRolesGuard = () => {
  return applyDecorators(SetMetadata(CONTEST_ROLES_DISABLE_KEY, true))
}

export const UseManagerGuard = () => {
  return applyDecorators(
    SetMetadata(ADMIN_NOT_NEEDED_KEY, true),
    UseGuards(ManagerGuard)
  )
}
