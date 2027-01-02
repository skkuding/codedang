import type { INestApplication } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { APP_GUARD } from '@nestjs/core'
import { JwtService } from '@nestjs/jwt'
import { Test } from '@nestjs/testing'
import { Role } from '@prisma/client'
import { expect } from 'chai'
import { stub } from 'sinon'
import { GroupMemberGuard, JwtAuthGuard, RolesService } from '@libs/auth'
import { JwtStrategy } from '../../../../libs/auth/src/jwt/jwt.strategy'
import { WorkbookController } from '../workbook/workbook.controller'
import { WorkbookService } from '../workbook/workbook.service'
import { CourseController, GroupController } from './group.controller'
import { CourseService, GroupService } from './group.service'

/**
 * GroupMemberGuard HTTP 수준 회귀 테스트
 *
 * 실제 Controller, JwtAuthGuard, GroupMemberGuard를 사용하고
 * Service와 RolesService는 stub으로 대체하므로 DB에 접근하지 않습니다.
 */

const secret = 'group-member-guard-test-secret'

const GROUP_ID = 10
const OTHER_GROUP_ID = 20
const LEADING_ZERO_GROUP_ID = 7
const MAX_GROUP_ID = 2_147_483_647

// [userId, groupId, isGroupLeader]
const memberships: [number, number, boolean][] = [
  [1, GROUP_ID, false], // Member
  [2, GROUP_ID, true], // Leader
  [3, OTHER_GROUP_ID, false], // GROUP_ID의 비멤버
  [6, LEADING_ZERO_GROUP_ID, false]
  // userId 4(Admin), 5(SuperAdmin)는 어느 그룹에도 가입하지 않음
]

const users = {
  member: { userId: 1, userRole: Role.User },
  leader: { userId: 2, userRole: Role.User },
  nonMember: { userId: 3, userRole: Role.User },
  admin: { userId: 4, userRole: Role.Admin },
  superAdmin: { userId: 5, userRole: Role.SuperAdmin },
  memberOf7: { userId: 6, userRole: Role.User }
}

const INVALID_GROUP_IDS = [
  '0',
  '-1',
  'abc',
  '5abc',
  '5.9',
  '1e3',
  '%205', // ' 5'
  String(MAX_GROUP_ID + 1)
]

describe('GroupMemberGuard (HTTP)', () => {
  let app: INestApplication
  let url: string

  const getUserRole = stub()
  const getUserGroup = stub().callsFake(
    async (userId: number, groupId: number) => {
      const found = memberships.find(
        ([uid, gid]) => uid === userId && gid === groupId
      )
      return found ? { isGroupLeader: found[2] } : null
    }
  )
  const groupService = {
    getGroupMembers: stub().resolves(['user01']),
    leaveGroup: stub().resolves({}),
    getCourse: stub().resolves({}),
    joinGroupById: stub().resolves({})
  }
  const getWorkbooksByGroupId = stub().resolves({ data: [], total: 0 })

  const request = (method: string, path: string, user?: keyof typeof users) => {
    const headers: Record<string, string> = {}
    if (user) {
      const token = new JwtService({ secret }).sign({
        ...users[user],
        username: user,
        tokenType: 'access'
      })
      headers.Authorization = `Bearer ${token}`
    }
    return fetch(`${url}${path}`, { method, headers })
  }

  before(async () => {
    const module = await Test.createTestingModule({
      controllers: [GroupController, CourseController, WorkbookController],
      providers: [
        {
          provide: ConfigService,
          useValue: new ConfigService({ ['JWT_SECRET']: secret })
        },
        JwtStrategy,
        { provide: RolesService, useValue: { getUserRole, getUserGroup } },
        { provide: GroupService, useValue: groupService },
        { provide: CourseService, useValue: {} },
        { provide: WorkbookService, useValue: { getWorkbooksByGroupId } },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: GroupMemberGuard }
      ]
    }).compile()
    app = module.createNestApplication({ logger: false })
    await app.listen(0, '127.0.0.1')
    url = await app.getUrl()
  })

  after(async () => {
    await app?.close()
  })

  beforeEach(() => {
    getUserRole.resetHistory()
    getUserGroup.resetHistory()
    Object.values(groupService).forEach((s) => s.resetHistory())
    getWorkbooksByGroupId.resetHistory()
  })

  describe('GET /group/:groupId/members (path)', () => {
    it('blocks a non-member of the path group', async () => {
      const res = await request(
        'GET',
        `/group/${GROUP_ID}/members`,
        'nonMember'
      )

      expect(res.status).to.equal(403)
      expect(getUserGroup.calledOnceWith(3, GROUP_ID)).to.be.true
      expect(groupService.getGroupMembers.called).to.be.false
    })

    for (const user of ['member', 'leader'] as const) {
      it(`allows a group ${user}`, async () => {
        const res = await request('GET', `/group/${GROUP_ID}/members`, user)

        expect(res.status).to.equal(200)
        expect(groupService.getGroupMembers.calledOnceWith(GROUP_ID)).to.be.true
      })
    }

    for (const user of ['admin', 'superAdmin'] as const) {
      it(`allows ${user} without a membership lookup`, async () => {
        const res = await request('GET', `/group/${GROUP_ID}/members`, user)

        expect(res.status).to.equal(200)
        expect(getUserGroup.called).to.be.false
        expect(groupService.getGroupMembers.calledOnceWith(GROUP_ID)).to.be.true
      })
    }

    it('returns 401 without a token', async () => {
      const res = await request('GET', `/group/${GROUP_ID}/members`)

      expect(res.status).to.equal(401)
      expect(getUserGroup.called).to.be.false
      expect(groupService.getGroupMembers.called).to.be.false
    })

    it('ignores the query groupId and checks the path groupId', async () => {
      // 비멤버가 자신이 가입한 그룹을 query로 넘겨도 path 그룹 기준으로 거부
      const blocked = await request(
        'GET',
        `/group/${GROUP_ID}/members?groupId=${OTHER_GROUP_ID}`,
        'nonMember'
      )
      expect(blocked.status).to.equal(403)
      expect(getUserGroup.calledOnceWith(3, GROUP_ID)).to.be.true

      getUserGroup.resetHistory()

      // path 그룹의 멤버라면 query 값과 무관하게 허용되고 Controller도 path 값을 사용
      const allowed = await request(
        'GET',
        `/group/${GROUP_ID}/members?groupId=${OTHER_GROUP_ID}`,
        'member'
      )
      expect(allowed.status).to.equal(200)
      expect(getUserGroup.calledOnceWith(1, GROUP_ID)).to.be.true
      expect(groupService.getGroupMembers.calledOnceWith(GROUP_ID)).to.be.true
    })

    it('treats a leading-zero id the same in the guard and the controller', async () => {
      const res = await request('GET', '/group/007/members', 'memberOf7')

      expect(res.status).to.equal(200)
      expect(getUserGroup.calledOnceWith(6, LEADING_ZERO_GROUP_ID)).to.be.true
      expect(groupService.getGroupMembers.calledOnceWith(LEADING_ZERO_GROUP_ID))
        .to.be.true
    })

    it('accepts the maximum 32-bit group id', async () => {
      const res = await request(
        'GET',
        `/group/${MAX_GROUP_ID}/members`,
        'nonMember'
      )

      expect(res.status).to.equal(403)
      expect(getUserGroup.calledOnceWith(3, MAX_GROUP_ID)).to.be.true
    })

    for (const user of ['member', 'admin'] as const) {
      it(`rejects invalid group ids with 400 before any lookup (${user})`, async () => {
        for (const groupId of INVALID_GROUP_IDS) {
          const res = await request('GET', `/group/${groupId}/members`, user)

          expect(res.status, `groupId=${groupId}`).to.equal(400)
        }
        expect(getUserRole.called).to.be.false
        expect(getUserGroup.called).to.be.false
        expect(groupService.getGroupMembers.called).to.be.false
      })
    }
  })

  describe('DELETE /course/:groupId/leave (path)', () => {
    it('blocks a non-member of the path group', async () => {
      const res = await request(
        'DELETE',
        `/course/${GROUP_ID}/leave?groupId=${OTHER_GROUP_ID}`,
        'nonMember'
      )

      expect(res.status).to.equal(403)
      expect(getUserGroup.calledOnceWith(3, GROUP_ID)).to.be.true
      expect(groupService.leaveGroup.called).to.be.false
    })

    it('allows a member and leaves the path group', async () => {
      const res = await request('DELETE', `/course/${GROUP_ID}/leave`, 'member')

      expect(res.status).to.equal(200)
      expect(groupService.leaveGroup.calledOnceWith(1, GROUP_ID)).to.be.true
    })

    it('rejects an invalid group id with 400 before any lookup', async () => {
      const res = await request('DELETE', '/course/5abc/leave', 'member')

      expect(res.status).to.equal(400)
      expect(getUserGroup.called).to.be.false
      expect(groupService.leaveGroup.called).to.be.false
    })
  })

  describe('query-based APIs (unchanged)', () => {
    it('blocks a non-member of the query group', async () => {
      const res = await request(
        'GET',
        `/workbook?groupId=${OTHER_GROUP_ID}`,
        'member'
      )

      expect(res.status).to.equal(403)
      expect(getWorkbooksByGroupId.called).to.be.false
    })

    it('allows a member of the query group', async () => {
      const res = await request(
        'GET',
        `/workbook?groupId=${OTHER_GROUP_ID}`,
        'nonMember'
      )

      expect(res.status).to.equal(200)
      expect(getUserGroup.calledOnceWith(3, OTHER_GROUP_ID)).to.be.true
      expect(getWorkbooksByGroupId.calledOnce).to.be.true
    })
  })

  describe('join and public APIs for non-members (unchanged)', () => {
    it('lets a non-member join a course', async () => {
      const res = await request('POST', `/course/${GROUP_ID}/join`, 'nonMember')

      expect(res.status).to.equal(201)
      expect(getUserGroup.called).to.be.false
      expect(groupService.joinGroupById.calledOnceWith(3, GROUP_ID)).to.be.true
    })

    it('lets a non-member view a course', async () => {
      const res = await request('GET', `/course/${GROUP_ID}`, 'nonMember')

      expect(res.status).to.equal(200)
      expect(getUserGroup.called).to.be.false
      expect(groupService.getCourse.calledOnceWith(GROUP_ID, 3)).to.be.true
    })
  })
})
