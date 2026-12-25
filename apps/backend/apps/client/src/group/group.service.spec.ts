import { CACHE_MANAGER } from '@nestjs/cache-manager'
import { ConfigService } from '@nestjs/config'
import { Test, type TestingModule } from '@nestjs/testing'
import { GroupType, Prisma } from '@prisma/client'
import type { Cache } from 'cache-manager'
import { expect } from 'chai'
import * as chai from 'chai'
import chaiExclude from 'chai-exclude'
import * as sinon from 'sinon'
import {
  ConflictFoundException,
  EntityNotExistException,
  ForbiddenAccessException
} from '@libs/exception'
import {
  PrismaService,
  PrismaTestService,
  type FlatTransactionClient
} from '@libs/prisma'
import { CourseService, GroupService } from './group.service'
import type { UserGroupData } from './interface/user-group-data.interface'

chai.use(chaiExclude)
describe('GroupService', () => {
  let service: GroupService
  let cache: Cache
  let prisma: PrismaTestService
  let transaction: FlatTransactionClient

  const sandbox = sinon.createSandbox()

  before(async function () {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GroupService,
        PrismaTestService,
        {
          provide: PrismaService,
          useExisting: PrismaTestService
        },
        ConfigService,
        {
          provide: CACHE_MANAGER,
          useFactory: () => ({
            set: () => [],
            get: () => []
          })
        }
      ]
    }).compile()
    service = module.get<GroupService>(GroupService)
    cache = module.get<Cache>(CACHE_MANAGER)
    prisma = module.get<PrismaTestService>(PrismaTestService)
  })

  beforeEach(async () => {
    transaction = await prisma.$begin()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(service as any).prisma = transaction
  })

  after(async () => {
    await prisma.$disconnect()
  })

  afterEach(async () => {
    await transaction.$rollback()
    sandbox.restore()
  })

  const createGroupWithMembers = async function (
    members: Prisma.UserGroupCreateManyGroupInput[],
    config: Prisma.InputJsonValue = {}
  ) {
    const group = await transaction.group.create({
      data: {
        groupName: 'test',
        groupType: GroupType.Course,
        config,
        userGroup: { createMany: { data: members } }
      }
    })
    return group.id
  }

  // user01, user02: leaders / user03, user04: members
  const createGroupWithLeadersAndMembers = (config?: Prisma.InputJsonValue) =>
    createGroupWithMembers(
      [
        { userId: 7, isGroupLeader: true },
        { userId: 8, isGroupLeader: true },
        { userId: 9, isGroupLeader: false },
        { userId: 10, isGroupLeader: false }
      ],
      config
    )

  it('should be defined', () => {
    expect(service).to.be.ok
  })

  describe('getCourse', () => {
    it('should return courseData for join when user is not joined to a group', async () => {
      const user01Id = 7
      const groupId = 3
      const res = await service.getCourse(groupId, user01Id)

      expect(res).to.deep.equal({
        id: 3,
        groupName: '자료구조',
        groupType: 'Course',
        courseInfo: {
          courseNum: 'SWE2017',
          classNum: 2,
          professor: '박영희',
          semester: '2025 Spring'
        },
        isJoined: false
      })
    })

    it('should return groupData when user is joined to a group', async () => {
      const user01Id = 7
      const groupId = 2

      const res = await service.getCourse(groupId, user01Id)

      expect(res).to.deep.equal({
        id: 2,
        groupName: '정보보호개론',
        groupType: 'Course',
        courseInfo: {
          courseNum: 'SWE3033',
          classNum: 42,
          professor: '형식킴',
          semester: '2025 Spring',
          week: 16,
          email: 'example01@skku.edu',
          website: 'https://seclab.com',
          office: null,
          phoneNum: null
        },
        isGroupLeader: true,
        isJoined: true
      })
    })

    it('should throw PrismaClientKnownRequestError when group not exists', async () => {
      const user01Id = 7
      const groupId = 99999

      await expect(service.getCourse(groupId, user01Id))
        .to.be.rejectedWith(Prisma.PrismaClientKnownRequestError)
        .and.eventually.have.property('code', 'P2025')
    })
  })

  describe('getCourseByInvitation', () => {
    it('should call getCourse', async () => {
      const groupId = 2
      const userId = 7
      sandbox.stub(cache, 'get').resolves(groupId)

      const res = await service.getGroupByInvitation(
        'invitationCodeKey',
        userId
      )

      expect(res).to.deep.equal({
        id: 2,
        groupName: '정보보호개론',
        groupType: 'Course',
        courseInfo: {
          courseNum: 'SWE3033',
          classNum: 42,
          professor: '형식킴',
          semester: '2025 Spring',
          week: 16,
          email: 'example01@skku.edu',
          website: 'https://seclab.com',
          office: null,
          phoneNum: null
        },
        isGroupLeader: true,
        isJoined: true
      })
    })

    it('should throw error if given invitation is invalid', async () => {
      const userId = 4
      sandbox.stub(cache, 'get').resolves(null)

      await expect(
        service.getGroupByInvitation('invalidInvitationCodeKey', userId)
      ).to.be.rejectedWith(EntityNotExistException)
    })
  })

  describe('getGroups', () => {
    it('should return a list of groups that showOnList is true', async () => {
      const take = 10
      const cursor = null
      const res = await service.getGroups(cursor, take)

      expect(res.total).to.equal(3)
      expect(res.data).to.deep.equal([
        {
          id: 2,
          groupName: '정보보호개론',
          description: null,
          memberNum: 11
        },
        {
          id: 3,
          groupName: '자료구조',
          description:
            '배열, 링크드리스트, 스택, 큐, 트리, 그래프 등 기본적인 자료구조와 알고리즘을 학습합니다.',
          memberNum: 1
        },
        {
          id: 4,
          groupName: '알고리즘',
          description:
            '정렬, 탐색, 동적계획법, 그리디 알고리즘 등 다양한 알고리즘 설계 기법을 학습합니다.',
          memberNum: 2
        }
      ])
    })

    it('should paginate all groups by cursor without duplicates or omissions', async () => {
      const config = { showOnList: true }
      const groupWithMembersId = await createGroupWithLeadersAndMembers(config)
      const fixtureIds = [
        groupWithMembersId,
        await createGroupWithMembers([], config),
        await createGroupWithMembers([], config),
        await createGroupWithMembers([], config)
      ]
      const { total } = await service.getGroups(null, 1)
      const take = 2
      const lastPageSize = total % take
      // A partial last page is what exposes off-by-one errors at the end of pagination
      expect(lastPageSize).to.be.within(1, fixtureIds.length)

      const pageSizes: number[] = []
      const groups: { id: number; memberNum: number }[] = []
      let cursor: number | null = null
      for (let page = 0; page <= total; page++) {
        const res = await service.getGroups(cursor, take)
        expect(res.total).to.equal(total)
        if (res.data.length === 0) break
        pageSizes.push(res.data.length)
        groups.push(...res.data)
        cursor = res.data[res.data.length - 1].id
      }

      const ids = groups.map(({ id }) => id)
      expect(pageSizes).to.deep.equal([
        ...new Array(Math.floor(total / take)).fill(take),
        lastPageSize
      ])
      // Fixtures are created last, so they hold the highest ids
      expect(ids.slice(-lastPageSize)).to.deep.equal(
        fixtureIds.slice(-lastPageSize)
      )
      expect(ids).to.deep.equal([...ids].sort((a, b) => a - b))
      expect(new Set(ids).size).to.equal(ids.length)
      expect(ids).to.have.lengthOf(total)
      expect(ids).to.include.members(fixtureIds)
      expect(
        groups.find(({ id }) => id === groupWithMembersId)?.memberNum
      ).to.equal(4)
    })
  })

  describe('getJoinedGroups', () => {
    it('should return a list of groups to which user belongs to', async () => {
      const userId = 7
      const res = await service.getJoinedGroups(userId, GroupType.Course)

      expect(res).to.deep.equal([
        {
          id: 2,
          groupName: '정보보호개론',
          courseInfo: {
            groupId: 2,
            courseNum: 'SWE3033',
            classNum: 42,
            professor: '형식킴',
            semester: '2025 Spring',
            week: 16,
            email: 'example01@skku.edu',
            website: 'https://seclab.com',
            office: null,
            phoneNum: null,
            blueprintCourseId: null
          },
          memberNum: 11,
          isGroupLeader: true
        }
      ])
    })

    describe('for a user without seeded memberships', () => {
      let newUserId: number

      beforeEach(async () => {
        const user = await transaction.user.create({
          data: {
            username: 'joined-groups-test',
            password: 'test',
            email: 'joined-groups-test@example.com'
          }
        })
        newUserId = user.id
      })

      it('should return joined courses ordered by join time in descending order', async () => {
        // Join times differ from group id order to make the sort key observable
        const middleId = await createGroupWithMembers([
          {
            userId: newUserId,
            isGroupLeader: false,
            createTime: new Date('2025-02-01')
          }
        ])
        const newestId = await createGroupWithMembers([
          {
            userId: newUserId,
            isGroupLeader: true,
            createTime: new Date('2025-03-01')
          }
        ])
        const oldestId = await createGroupWithMembers([
          {
            userId: newUserId,
            isGroupLeader: false,
            createTime: new Date('2025-01-01')
          }
        ])

        const res = await service.getJoinedGroups(newUserId, GroupType.Course)

        expect(res).to.deep.equal([
          {
            id: newestId,
            groupName: 'test',
            memberNum: 1,
            isGroupLeader: true
          },
          {
            id: middleId,
            groupName: 'test',
            memberNum: 1,
            isGroupLeader: false
          },
          {
            id: oldestId,
            groupName: 'test',
            memberNum: 1,
            isGroupLeader: false
          }
        ])
      })

      it('should return an empty array when user has joined no course', async () => {
        const res = await service.getJoinedGroups(newUserId, GroupType.Course)

        expect(res).to.deep.equal([])
      })
    })
  })

  describe('joinGroupById', () => {
    let groupId: number
    const userId = 7

    const createTestGroup = async function () {
      const group = await transaction.group.create({
        data: {
          groupName: 'test',
          description: 'test',
          config: {
            allowJoinFromSearch: true,
            requireApprovalBeforeJoin: false,
            allowJoinWithURL: true
          }
        }
      })
      return group.id
    }

    it('should return {isJoined: true} when group not set as requireApprovalBeforeJoin', async () => {
      groupId = await createTestGroup()
      sandbox.stub(cache, 'get').resolves(groupId)
      const res = await service.joinGroupById(userId, groupId, 'invitationCode')
      const userGroupData: UserGroupData = {
        userId,
        groupId,
        isGroupLeader: false
      }

      expect(res)
        .excludingEvery(['createTime', 'updateTime'])
        .to.deep.equal({
          userGroupData: {
            ...userGroupData,
            createTime: undefined,
            updateTime: undefined
          },
          isJoined: true
        })
    })

    it('should throw ConflictFoundException when user is already group memeber', async () => {
      groupId = await createTestGroup()
      sandbox.stub(cache, 'get').resolves(groupId)
      await transaction.userGroup.create({
        data: {
          userId,
          groupId,
          isGroupLeader: false,
          createTime: new Date(),
          updateTime: new Date()
        }
      })

      await expect(
        service.joinGroupById(userId, groupId, 'invitationCode')
      ).to.be.rejectedWith(ConflictFoundException)
    })
  })

  describe('leaveGroup', () => {
    const groupId = 3
    const userId = 7
    beforeEach(async () => {
      await transaction.userGroup.createMany({
        data: [
          {
            userId,
            groupId,
            isGroupLeader: false
          },
          {
            userId: 5,
            groupId,
            isGroupLeader: true
          }
        ]
      })
    })

    const createAssignmentWithRecords = async function (
      courseId: number,
      userIds: number[]
    ) {
      const { id: problemId } = await transaction.problem.findFirstOrThrow({
        select: { id: true }
      })
      const { id: assignmentId } = await transaction.assignment.create({
        data: {
          groupId: courseId,
          title: 'test',
          description: 'test',
          startTime: new Date(),
          endTime: new Date(),
          assignmentProblem: { create: { order: 0, problemId } }
        }
      })
      await transaction.assignmentRecord.createMany({
        data: userIds.map((id) => ({ assignmentId, userId: id }))
      })
      await transaction.assignmentProblemRecord.createMany({
        data: userIds.map((id) => ({ assignmentId, userId: id, problemId }))
      })
      return assignmentId
    }

    const expectRecordOwners = async function (
      assignmentIds: number[],
      owners: { assignmentId: number; userId: number }[]
    ) {
      const where = { assignmentId: { in: assignmentIds } }
      const select = { assignmentId: true, userId: true }
      expect(
        await transaction.assignmentRecord.findMany({ where, select })
      ).to.have.deep.members(owners)
      expect(
        await transaction.assignmentProblemRecord.findMany({ where, select })
      ).to.have.deep.members(owners)
    }

    it('should return deleted userGroup when valid userId and groupId passed', async () => {
      const res = await service.leaveGroup(userId, groupId)

      expect(res).excluding(['createTime', 'updateTime']).to.deep.equal({
        userId,
        groupId,
        isGroupLeader: false,
        createTime: undefined,
        updateTime: undefined
      })
      expect(
        await transaction.userGroup.count({ where: { userId, groupId } })
      ).to.equal(0)
    })

    it('should allow a member to leave when the group has a single leader', async () => {
      const courseId = await createGroupWithMembers([
        { userId: 9, isGroupLeader: true },
        { userId, isGroupLeader: false }
      ])

      await service.leaveGroup(userId, courseId)

      expect(
        await transaction.userGroup.findMany({
          where: { groupId: courseId },
          select: { userId: true, isGroupLeader: true }
        })
      ).to.deep.equal([{ userId: 9, isGroupLeader: true }])
    })

    it('should allow a leader to leave when other leaders remain', async () => {
      const courseId = await createGroupWithMembers([
        { userId, isGroupLeader: true },
        { userId: 9, isGroupLeader: true }
      ])

      const res = await service.leaveGroup(userId, courseId)

      expect(res).to.include({ userId, groupId: courseId, isGroupLeader: true })
      expect(
        await transaction.userGroup.findMany({
          where: { groupId: courseId },
          select: { userId: true, isGroupLeader: true }
        })
      ).to.deep.equal([{ userId: 9, isGroupLeader: true }])
    })

    it('should throw ConflictFoundException and keep all data when the only leader tries to leave', async () => {
      const courseId = await createGroupWithMembers([
        { userId, isGroupLeader: true },
        { userId: 8, isGroupLeader: false }
      ])
      const assignmentId = await createAssignmentWithRecords(courseId, [userId])

      await expect(service.leaveGroup(userId, courseId)).to.be.rejectedWith(
        ConflictFoundException
      )
      expect(
        await transaction.userGroup.findFirst({
          where: { userId, groupId: courseId },
          select: { isGroupLeader: true }
        })
      ).to.deep.equal({ isGroupLeader: true })
      await expectRecordOwners([assignmentId], [{ assignmentId, userId }])
    })

    it('should delete only the leaving user assignment records of the course', async () => {
      const courseId = await createGroupWithMembers([
        { userId: 9, isGroupLeader: true },
        { userId, isGroupLeader: false },
        { userId: 8, isGroupLeader: false }
      ])
      const otherCourseId = await createGroupWithMembers([
        { userId: 9, isGroupLeader: true },
        { userId, isGroupLeader: false }
      ])
      const assignmentId = await createAssignmentWithRecords(courseId, [
        userId,
        8
      ])
      const secondAssignmentId = await createAssignmentWithRecords(courseId, [
        userId,
        8
      ])
      const otherAssignmentId = await createAssignmentWithRecords(
        otherCourseId,
        [userId]
      )

      await service.leaveGroup(userId, courseId)

      await expectRecordOwners(
        [assignmentId, secondAssignmentId, otherAssignmentId],
        [
          { assignmentId, userId: 8 },
          { assignmentId: secondAssignmentId, userId: 8 },
          { assignmentId: otherAssignmentId, userId }
        ]
      )
    })

    it('should allow a member to leave and delete records when the group has no leader', async () => {
      const courseId = await createGroupWithMembers([
        { userId, isGroupLeader: false },
        { userId: 8, isGroupLeader: false }
      ])
      const assignmentId = await createAssignmentWithRecords(courseId, [
        userId,
        8
      ])

      const res = await service.leaveGroup(userId, courseId)

      expect(res).to.include({ userId, groupId: courseId })
      expect(
        await transaction.userGroup.count({
          where: { userId, groupId: courseId }
        })
      ).to.equal(0)
      await expectRecordOwners([assignmentId], [{ assignmentId, userId: 8 }])
    })

    it('should throw P2025 when user is not a group member', async () => {
      const courseId = await createGroupWithMembers([
        { userId: 9, isGroupLeader: true }
      ])

      // AssignmentRecord side effects are not asserted: leaveGroup is not atomic yet (tracked separately)
      await expect(service.leaveGroup(userId, courseId))
        .to.be.rejectedWith(Prisma.PrismaClientKnownRequestError)
        .and.eventually.have.property('code', 'P2025')
    })

    it('should throw P2025 when group does not exist', async () => {
      await expect(service.leaveGroup(userId, 99999))
        .to.be.rejectedWith(Prisma.PrismaClientKnownRequestError)
        .and.eventually.have.property('code', 'P2025')
    })
  })

  describe('getGroupMembers', () => {
    it('should return only non-leader members', async () => {
      const groupId = await createGroupWithLeadersAndMembers()

      const res = await service.getGroupMembers(groupId)

      expect(res).to.have.members(['user03', 'user04'])
    })
  })

  describe('getGroupLeaders', () => {
    it('should return only group leaders', async () => {
      const groupId = await createGroupWithLeadersAndMembers()

      const res = await service.getGroupLeaders(groupId)

      expect(res).to.have.members(['user01', 'user02'])
    })
  })
})

describe('CourseService', () => {
  let service: CourseService
  let prisma: PrismaTestService
  let transaction: FlatTransactionClient

  before(async function () {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CourseService,
        PrismaTestService,
        {
          provide: PrismaService,
          useExisting: PrismaTestService
        }
      ]
    }).compile()
    service = module.get<CourseService>(CourseService)
    prisma = module.get<PrismaTestService>(PrismaTestService)
  })

  beforeEach(async () => {
    transaction = await prisma.$begin()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(service as any).prisma = transaction
  })

  afterEach(async () => {
    await transaction.$rollback()
  })

  after(async () => {
    await prisma.$disconnect()
  })

  describe('createCourseQnAComment', () => {
    // seed: 그룹 2(정보보호개론)는 Course이며 user01은 리더, user02/user03은 일반 멤버, contestAdmin은 비멤버
    const courseId = 2
    const privateOrder = 1001
    const publicOrder = 1002
    const content = 'comment for authorization test'

    let leaderId: number
    let authorId: number
    let memberId: number
    let nonMemberId: number
    let privateQnAId: number
    let publicQnAId: number

    const getUserId = async (username: string) =>
      (
        await transaction.user.findUniqueOrThrow({
          where: { username },
          select: { id: true }
        })
      ).id

    beforeEach(async () => {
      leaderId = await getUserId('user01')
      authorId = await getUserId('user02')
      memberId = await getUserId('user03')
      nonMemberId = await getUserId('contestAdmin')

      // 거부 시 상태가 바뀌지 않았는지 구분할 수 있도록 기본값(false, 빈 readBy)과 다른 상태로 만든다.
      const createQnA = (order: number, isPrivate: boolean) =>
        transaction.courseQnA.create({
          data: {
            groupId: courseId,
            createdById: authorId,
            order,
            title: `authorization test qna ${order}`,
            content: 'authorization test qna content',
            isPrivate,
            isResolved: true,
            readBy: [authorId]
          }
        })
      privateQnAId = (await createQnA(privateOrder, true)).id
      publicQnAId = (await createQnA(publicOrder, false)).id
    })

    const expectUnchanged = async (qnaId: number) => {
      const qna = await transaction.courseQnA.findUniqueOrThrow({
        where: { id: qnaId },
        select: { isResolved: true, readBy: true }
      })
      expect(qna).to.deep.equal({ isResolved: true, readBy: [authorId] })
      expect(
        await transaction.courseQnAComment.count({
          where: { courseQnAId: qnaId }
        })
      ).to.equal(0)
    }

    const expectCommented = async (
      qnaId: number,
      commenterId: number,
      isCourseStaff: boolean
    ) => {
      const comments = await transaction.courseQnAComment.findMany({
        where: { courseQnAId: qnaId },
        select: { createdById: true, isCourseStaff: true, order: true }
      })
      expect(comments).to.deep.equal([
        { createdById: commenterId, isCourseStaff, order: 1 }
      ])
      const qna = await transaction.courseQnA.findUniqueOrThrow({
        where: { id: qnaId },
        select: { isResolved: true, readBy: true }
      })
      expect(qna).to.deep.equal({
        isResolved: isCourseStaff,
        readBy: [commenterId]
      })
    }

    it('should forbid a non-member from commenting on a public QnA', async () => {
      await expect(
        service.createCourseQnAComment(
          nonMemberId,
          courseId,
          publicOrder,
          content
        )
      ).to.be.rejectedWith(ForbiddenAccessException)
      await expectUnchanged(publicQnAId)
    })

    it('should forbid a non-member from commenting on a private QnA', async () => {
      await expect(
        service.createCourseQnAComment(
          nonMemberId,
          courseId,
          privateOrder,
          content
        )
      ).to.be.rejectedWith(ForbiddenAccessException)
      await expectUnchanged(privateQnAId)
    })

    it("should forbid a member from commenting on another user's private QnA", async () => {
      await expect(
        service.createCourseQnAComment(
          memberId,
          courseId,
          privateOrder,
          content
        )
      ).to.be.rejectedWith(ForbiddenAccessException)
      await expectUnchanged(privateQnAId)
    })

    it('should forbid the author who left the course', async () => {
      await transaction.userGroup.delete({
        where: {
          // eslint-disable-next-line @typescript-eslint/naming-convention
          userId_groupId: { userId: authorId, groupId: courseId }
        }
      })

      await expect(
        service.createCourseQnAComment(
          authorId,
          courseId,
          privateOrder,
          content
        )
      ).to.be.rejectedWith(ForbiddenAccessException)
      await expectUnchanged(privateQnAId)
    })

    it('should forbid a non-member even if the QnA does not exist', async () => {
      await expect(
        service.createCourseQnAComment(nonMemberId, courseId, 99999, content)
      ).to.be.rejectedWith(ForbiddenAccessException)
    })

    it('should allow the author to comment on own private QnA', async () => {
      const comment = await service.createCourseQnAComment(
        authorId,
        courseId,
        privateOrder,
        content
      )

      expect(comment.content).to.equal(content)
      await expectCommented(privateQnAId, authorId, false)
    })

    it('should allow a course leader to comment on a private QnA', async () => {
      // 리더 댓글로 false → true 전환을 검증하기 위해 미해결 상태에서 시작한다.
      await transaction.courseQnA.update({
        where: { id: privateQnAId },
        data: { isResolved: false }
      })

      await service.createCourseQnAComment(
        leaderId,
        courseId,
        privateOrder,
        content
      )

      await expectCommented(privateQnAId, leaderId, true)
    })

    it('should allow a member to comment on a public QnA', async () => {
      await service.createCourseQnAComment(
        memberId,
        courseId,
        publicOrder,
        content
      )

      await expectCommented(publicQnAId, memberId, false)
    })

    it('should throw EntityNotExistException when the QnA does not exist', async () => {
      await expect(
        service.createCourseQnAComment(memberId, courseId, 99999, content)
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should throw EntityNotExistException when the course does not exist', async () => {
      await expect(
        service.createCourseQnAComment(memberId, 99999, privateOrder, content)
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should not resolve a QnA of another course with the same order', async () => {
      // seed: 그룹 1의 order 2 QnA는 존재하지만 그룹 2에는 없다
      await expect(
        service.createCourseQnAComment(memberId, courseId, 2, content)
      ).to.be.rejectedWith(EntityNotExistException)
    })
  })
})
