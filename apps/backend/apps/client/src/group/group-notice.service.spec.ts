// Tests for the course notice and comment methods of GroupService (group.service.ts)
import { CACHE_MANAGER } from '@nestjs/cache-manager'
import { ForbiddenException, NotAcceptableException } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Test, type TestingModule } from '@nestjs/testing'
import { Role, type Prisma } from '@prisma/client'
import { expect } from 'chai'
import {
  EntityNotExistException,
  ForbiddenAccessException
} from '@libs/exception'
import {
  PrismaService,
  PrismaTestService,
  type FlatTransactionClient
} from '@libs/prisma'
import { CourseNoticeOrder } from './enum/course-notice-order.enum'
import { GroupService } from './group.service'

describe('GroupService - Course Notice', () => {
  let service: GroupService
  let prisma: PrismaTestService
  let transaction: FlatTransactionClient

  const nonexistentId = 999999
  let userSequence = 0

  let leader: { id: number; username: string }
  let memberId: number
  let nonMemberId: number
  let groupId: number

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
  })

  const createUser = async function (
    data: Pick<Prisma.UserCreateInput, 'role' | 'studentId'> = {}
  ) {
    userSequence++
    return await transaction.user.create({
      data: {
        username: `notice-test-${userSequence}`,
        nickname: `notice-test-${userSequence}`,
        password: 'test',
        email: `notice-test-${userSequence}@example.com`,
        ...data
      },
      select: { id: true, username: true }
    })
  }

  const createGroup = async function (
    members: Prisma.UserGroupCreateManyGroupInput[]
  ) {
    const group = await transaction.group.create({
      data: {
        groupName: 'notice-test-group',
        config: {},
        userGroup: { createMany: { data: members } }
      }
    })
    return group.id
  }

  const createNotice = async function (
    noticeGroupId: number,
    data: Partial<Prisma.CourseNoticeUncheckedCreateInput> = {}
  ) {
    return await transaction.courseNotice.create({
      data: {
        groupId: noticeGroupId,
        title: 'test',
        content: 'test',
        ...data
      }
    })
  }

  // A group whose members are the leader and memberId; nonMemberId belongs to no group
  beforeEach(async () => {
    leader = await createUser()
    memberId = (await createUser()).id
    nonMemberId = (await createUser()).id
    groupId = await createGroup([
      { userId: leader.id, isGroupLeader: true },
      { userId: memberId, isGroupLeader: false }
    ])
  })

  describe('isForbiddenNotice', () => {
    it('should return false for a group member on a private notice', async () => {
      const { id } = await createNotice(groupId, { isPublic: false })

      expect(await service.isForbiddenNotice({ id, userId: memberId })).to.be
        .false
    })

    it('should return false for a non-member on a public notice', async () => {
      const { id } = await createNotice(groupId, { isPublic: true })

      expect(await service.isForbiddenNotice({ id, userId: nonMemberId })).to.be
        .false
    })

    it('should return true for a non-member on a private notice', async () => {
      const { id } = await createNotice(groupId, { isPublic: false })

      expect(await service.isForbiddenNotice({ id, userId: nonMemberId })).to.be
        .true
    })

    it('should throw EntityNotExistException when notice does not exist', async () => {
      await expect(
        service.isForbiddenNotice({ id: nonexistentId, userId: memberId })
      ).to.be.rejectedWith(EntityNotExistException)
    })
  })

  describe('getUnreadCourseNoticeCount', () => {
    it('should count unread notices of joined groups and exclude private notices of other groups', async () => {
      const otherGroupId = await createGroup([
        { userId: leader.id, isGroupLeader: true }
      ])
      // Seed public notices are visible to every user, so compare the difference
      const { unreadCount: before } = await service.getUnreadCourseNoticeCount({
        userId: memberId
      })

      await createNotice(groupId, { isPublic: false })
      await createNotice(groupId, { isPublic: true })
      await createNotice(otherGroupId, { isPublic: false })

      const { unreadCount: after } = await service.getUnreadCourseNoticeCount({
        userId: memberId
      })
      expect(after - before).to.equal(2)
    })

    it('should not count notices the user has already read', async () => {
      const getUnreadCount = async () =>
        (await service.getUnreadCourseNoticeCount({ userId: memberId }))
          .unreadCount
      const before = await getUnreadCount()

      await createNotice(groupId, { readBy: [memberId] })
      const { id } = await createNotice(groupId)
      expect(await getUnreadCount()).to.equal(before + 1)

      await service.markAsRead({ userId: memberId, courseNoticeId: id })
      expect(await getUnreadCount()).to.equal(before)
    })
  })

  describe('getLatestCourseNotice', () => {
    it('should return the most recently updated notice the user can access', async () => {
      const otherGroupId = await createGroup([
        { userId: leader.id, isGroupLeader: true }
      ])
      const latest = await createNotice(groupId, {
        title: 'latest accessible',
        updateTime: new Date('2099-01-01')
      })
      await createNotice(otherGroupId, {
        isPublic: false,
        updateTime: new Date('2099-02-01')
      })

      const res = await service.getLatestCourseNotice({ userId: memberId })

      expect(res).to.deep.equal({
        id: latest.id,
        title: 'latest accessible',
        groupId,
        groupName: 'notice-test-group',
        updateTime: new Date('2099-01-01'),
        isRead: false
      })
    })

    it('should mark the latest notice as read when the user has read it', async () => {
      await createNotice(groupId, {
        updateTime: new Date('2099-01-01'),
        readBy: [memberId]
      })

      const res = await service.getLatestCourseNotice({ userId: memberId })

      expect(res.isRead).to.be.true
    })

    it('should throw EntityNotExistException when no notice is accessible', async () => {
      // Hide seed public notices; the test transaction is rolled back afterwards
      await transaction.courseNotice.updateMany({
        where: { isPublic: true },
        data: { isPublic: false }
      })

      await expect(
        service.getLatestCourseNotice({ userId: nonMemberId })
      ).to.be.rejectedWith(EntityNotExistException)
    })
  })

  describe('getCourseNotices', () => {
    const getCourseNotices = (
      args: Partial<Parameters<GroupService['getCourseNotices']>[0]> & {
        userId: number
      }
    ) =>
      service.getCourseNotices({
        groupId,
        cursor: null,
        take: 10,
        readFilter: 'all',
        ...args
      })

    it('should return public and private notices of the group to a member', async () => {
      const publicNotice = await createNotice(groupId, { isPublic: true })
      const privateNotice = await createNotice(groupId, { isPublic: false })
      const otherGroupId = await createGroup([
        { userId: memberId, isGroupLeader: false }
      ])
      await createNotice(otherGroupId, { isPublic: true })

      const res = await getCourseNotices({ userId: memberId })

      expect(res.data.map(({ id }) => id)).to.have.members([
        publicNotice.id,
        privateNotice.id
      ])
      expect(res.total).to.equal(2)
    })

    it('should return only public notices to a non-member', async () => {
      const publicNotice = await createNotice(groupId, { isPublic: true })
      await createNotice(groupId, { isPublic: false })

      const res = await getCourseNotices({ userId: nonMemberId })

      expect(res.data.map(({ id }) => id)).to.deep.equal([publicNotice.id])
      expect(res.total).to.equal(1)
    })

    it('should separate fixed notices from regular notices', async () => {
      const fixedNotice = await createNotice(groupId, { isFixed: true })
      const regularNotice = await createNotice(groupId, { isFixed: false })

      const fixed = await getCourseNotices({ userId: memberId, fixed: true })
      const regular = await getCourseNotices({ userId: memberId })

      expect(fixed.data.map(({ id }) => id)).to.deep.equal([fixedNotice.id])
      expect(regular.data.map(({ id }) => id)).to.deep.equal([regularNotice.id])
    })

    it('should exclude read notices when readFilter is unread', async () => {
      await createNotice(groupId, { readBy: [leader.id, memberId] })
      // Read by another user only; notices with NULL readBy are excluded (tracked separately)
      const unreadNotice = await createNotice(groupId, { readBy: [leader.id] })

      const res = await getCourseNotices({
        userId: memberId,
        readFilter: 'unread'
      })

      expect(res.data.map(({ id }) => id)).to.deep.equal([unreadNotice.id])
      expect(res.total).to.equal(1)
    })

    it('should search notice titles case-insensitively', async () => {
      const matched = await createNotice(groupId, { title: 'Midterm Exam' })
      await createNotice(groupId, { title: 'Homework' })

      const res = await getCourseNotices({
        userId: memberId,
        search: 'midterm'
      })

      expect(res.data.map(({ id }) => id)).to.deep.equal([matched.id])
    })

    it('should return the summary of each notice', async () => {
      const notice = await createNotice(groupId, {
        title: 'summary',
        createdById: leader.id,
        updateTime: new Date('2099-01-01'),
        readBy: [memberId]
      })
      await transaction.courseNoticeComment.createMany({
        data: [
          { courseNoticeId: notice.id, createdById: memberId, content: 'a' },
          { courseNoticeId: notice.id, createdById: memberId, content: 'b' }
        ]
      })

      const res = await getCourseNotices({ userId: memberId })

      expect(res.data).to.deep.equal([
        {
          id: notice.id,
          title: 'summary',
          updateTime: new Date('2099-01-01'),
          isFixed: false,
          commentCount: 2,
          isRead: true,
          createdBy: leader.username
        }
      ])
    })

    it('should return total regardless of take', async () => {
      await createNotice(groupId)
      await createNotice(groupId)
      await createNotice(groupId)

      const res = await getCourseNotices({ userId: memberId, take: 1 })

      expect(res.data).to.have.lengthOf(1)
      expect(res.total).to.equal(3)
    })

    it('should sort notices by the given order', async () => {
      const first = await createNotice(groupId, {
        createTime: new Date('2099-01-01'),
        updateTime: new Date('2099-03-01')
      })
      const second = await createNotice(groupId, {
        createTime: new Date('2099-02-01'),
        updateTime: new Date('2099-01-01')
      })
      const third = await createNotice(groupId, {
        createTime: new Date('2099-03-01'),
        updateTime: new Date('2099-02-01')
      })
      const cases: [CourseNoticeOrder, number[]][] = [
        [CourseNoticeOrder.createTimeASC, [first.id, second.id, third.id]],
        [CourseNoticeOrder.createTimeDESC, [third.id, second.id, first.id]],
        [CourseNoticeOrder.updateTimeASC, [second.id, third.id, first.id]],
        [CourseNoticeOrder.updateTimeDESC, [first.id, third.id, second.id]]
      ]

      for (const [order, expectedIds] of cases) {
        const res = await getCourseNotices({ userId: memberId, order })
        expect(
          res.data.map(({ id }) => id),
          order
        ).to.deep.equal(expectedIds)
      }
    })

    it('should paginate all notices by cursor without duplicates or omissions', async () => {
      // Creation order differs from createTime order to make the sort key observable
      const notices: { id: number; createTime: Date }[] = []
      for (const day of [3, 1, 5, 2, 4]) {
        notices.push(
          await createNotice(groupId, {
            createTime: new Date(`2099-01-0${day}`)
          })
        )
      }
      const expectedIds = [...notices]
        .sort((a, b) => a.createTime.getTime() - b.createTime.getTime())
        .map(({ id }) => id)
      const take = 2

      const pageSizes: number[] = []
      const ids: number[] = []
      let cursor: number | null = null
      for (let page = 0; page <= notices.length; page++) {
        const res = await getCourseNotices({
          userId: memberId,
          order: CourseNoticeOrder.createTimeASC,
          cursor,
          take
        })
        expect(res.total).to.equal(notices.length)
        if (res.data.length === 0) break
        pageSizes.push(res.data.length)
        ids.push(...res.data.map(({ id }) => id))
        cursor = res.data[res.data.length - 1].id
      }

      expect(pageSizes).to.deep.equal([2, 2, 1])
      expect(ids).to.deep.equal(expectedIds)
    })
  })

  describe('getCourseNoticeByID', () => {
    it('should return a private notice to a group member', async () => {
      const notice = await createNotice(groupId, {
        isPublic: false,
        title: 'private',
        content: 'content',
        createdById: leader.id,
        createTime: new Date('2099-01-01'),
        updateTime: new Date('2099-01-02')
      })

      const res = await service.getCourseNoticeByID({
        userId: memberId,
        groupId,
        id: notice.id
      })

      expect(res.current).to.deep.equal({
        groupId,
        isPublic: false,
        title: 'private',
        content: 'content',
        createTime: new Date('2099-01-01'),
        updateTime: new Date('2099-01-02'),
        createdBy: leader.username,
        // eslint-disable-next-line @typescript-eslint/naming-convention
        _count: { CourseNoticeComment: 0 }
      })
    })

    it('should mark the notice as read only once', async () => {
      const { id } = await createNotice(groupId)

      await service.getCourseNoticeByID({ userId: memberId, groupId, id })
      await service.getCourseNoticeByID({ userId: memberId, groupId, id })

      const { readBy } = await transaction.courseNotice.findUniqueOrThrow({
        where: { id }
      })
      expect(readBy).to.deep.equal([memberId])
    })

    it('should return a public notice to a non-member', async () => {
      const { id } = await createNotice(groupId, { isPublic: true })

      const res = await service.getCourseNoticeByID({
        userId: nonMemberId,
        groupId,
        id
      })

      expect(res.current).to.include({ groupId, isPublic: true })
    })

    it('should throw ForbiddenAccessException to a non-member on a private notice', async () => {
      const { id } = await createNotice(groupId, { isPublic: false })

      await expect(
        service.getCourseNoticeByID({ userId: nonMemberId, groupId, id })
      ).to.be.rejectedWith(ForbiddenAccessException)
      const { readBy } = await transaction.courseNotice.findUniqueOrThrow({
        where: { id }
      })
      expect(readBy).to.deep.equal([])
    })

    it('should throw EntityNotExistException when the notice belongs to another group', async () => {
      const otherGroupId = await createGroup([
        { userId: memberId, isGroupLeader: false }
      ])
      const { id } = await createNotice(otherGroupId)

      await expect(
        service.getCourseNoticeByID({ userId: memberId, groupId, id })
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should throw EntityNotExistException when the notice does not exist', async () => {
      await expect(
        service.getCourseNoticeByID({
          userId: memberId,
          groupId,
          id: nonexistentId
        })
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should return the adjacent notices of the same group as prev and next', async () => {
      const otherGroupId = await createGroup([
        { userId: memberId, isGroupLeader: false }
      ])
      const first = await createNotice(groupId, {
        isPublic: true,
        title: 'first'
      })
      // Created between first and second to check that other groups are skipped
      await createNotice(otherGroupId, { isPublic: true })
      const second = await createNotice(groupId, {
        isPublic: true,
        title: 'second'
      })
      const third = await createNotice(groupId, {
        isPublic: true,
        title: 'third'
      })

      const middle = await service.getCourseNoticeByID({
        userId: memberId,
        groupId,
        id: second.id
      })
      const head = await service.getCourseNoticeByID({
        userId: memberId,
        groupId,
        id: first.id
      })
      const tail = await service.getCourseNoticeByID({
        userId: memberId,
        groupId,
        id: third.id
      })

      expect(middle.prev).to.deep.equal({ id: first.id, title: 'first' })
      expect(middle.next).to.deep.equal({ id: third.id, title: 'third' })
      expect(head.prev).to.be.null
      expect(head.next).to.deep.equal({ id: second.id, title: 'second' })
      expect(tail.next).to.be.null
    })
  })

  describe('markAsRead', () => {
    it('should add the user to readBy while keeping existing readers', async () => {
      const { id } = await createNotice(groupId, { readBy: [leader.id] })

      await service.markAsRead({ userId: memberId, courseNoticeId: id })

      const { readBy } = await transaction.courseNotice.findUniqueOrThrow({
        where: { id }
      })
      expect(readBy).to.have.members([leader.id, memberId])
    })

    it('should throw EntityNotExistException when the notice does not exist', async () => {
      await expect(
        service.markAsRead({ userId: memberId, courseNoticeId: nonexistentId })
      ).to.be.rejectedWith(EntityNotExistException)
    })
  })

  describe('Course Notice Comment', () => {
    const deletedContent = 'This is a deleted comment.'
    let otherMemberId: number
    let privateNoticeId: number
    let publicNoticeId: number

    const createComment = async function (
      courseNoticeId: number,
      createdById: number | null,
      data: Partial<Prisma.CourseNoticeCommentUncheckedCreateInput> = {}
    ) {
      return await transaction.courseNoticeComment.create({
        data: { courseNoticeId, createdById, content: 'comment', ...data }
      })
    }

    const findComment = (id: number) =>
      transaction.courseNoticeComment.findUnique({ where: { id } })

    beforeEach(async () => {
      otherMemberId = (await createUser()).id
      await transaction.userGroup.create({
        data: { userId: otherMemberId, groupId, isGroupLeader: false }
      })
      privateNoticeId = (await createNotice(groupId, { isPublic: false })).id
      publicNoticeId = (await createNotice(groupId, { isPublic: true })).id
    })

    describe('getCourseNoticeComments', () => {
      // Every case fits in one page; replies split across pages are tracked separately
      const getComments = (
        id: number,
        userId: number,
        userRole: Role = Role.User
      ) =>
        service.getCourseNoticeComments({
          id,
          userId,
          userRole,
          cursor: null,
          take: 100
        })

      it('should return comments of a private notice to a group member', async () => {
        const created = await createComment(privateNoticeId, leader.id)

        const res = await getComments(privateNoticeId, memberId)

        expect(res.map(({ comment }) => comment.id)).to.deep.equal([created.id])
      })

      it('should throw ForbiddenAccessException to a non-member on a private notice', async () => {
        await createComment(privateNoticeId, leader.id)

        await expect(
          getComments(privateNoticeId, nonMemberId)
        ).to.be.rejectedWith(ForbiddenAccessException)
      })

      it('should return comments of a public notice to a non-member', async () => {
        const created = await createComment(publicNoticeId, leader.id)

        const res = await getComments(publicNoticeId, nonMemberId)

        expect(res.map(({ comment }) => comment.id)).to.deep.equal([created.id])
      })

      it('should list the latest comment first with replies in creation order', async () => {
        const older = await createComment(publicNoticeId, memberId)
        const newer = await createComment(publicNoticeId, memberId)
        const firstReply = await createComment(publicNoticeId, leader.id, {
          replyOnId: older.id
        })
        const secondReply = await createComment(publicNoticeId, otherMemberId, {
          replyOnId: older.id
        })

        const res = await getComments(publicNoticeId, memberId)

        expect(
          res.map(({ comment, replys }) => ({
            id: comment.id,
            replyIds: replys.map(({ id }) => id)
          }))
        ).to.deep.equal([
          { id: newer.id, replyIds: [] },
          { id: older.id, replyIds: [firstReply.id, secondReply.id] }
        ])
      })

      it('should mask the student id of comment authors', async () => {
        const author = await createUser({ studentId: '2025123456' })
        await createComment(publicNoticeId, author.id)

        const [{ comment }] = await getComments(publicNoticeId, memberId)

        expect(comment.createdBy).to.deep.equal({
          username: author.username,
          studentId: '2025######'
        })
      })

      it('should hide the content of a secret comment from other members', async () => {
        await createComment(privateNoticeId, leader.id, {
          isSecret: true,
          content: 'secret'
        })

        const [{ comment }] = await getComments(privateNoticeId, otherMemberId)

        expect(comment).to.include({
          isSecret: true,
          content: '',
          createdById: leader.id
        })
        // The author stays visible with the masked default studentId
        expect(comment.createdBy).to.deep.equal({
          username: leader.username,
          studentId: '0000######'
        })
      })

      it('should show a secret comment to its author', async () => {
        await createComment(privateNoticeId, memberId, {
          isSecret: true,
          content: 'secret'
        })

        const [{ comment }] = await getComments(privateNoticeId, memberId)

        expect(comment.content).to.equal('secret')
      })

      it('should show a secret comment to the group leader', async () => {
        await createComment(privateNoticeId, memberId, {
          isSecret: true,
          content: 'secret'
        })

        const [{ comment }] = await getComments(privateNoticeId, leader.id)

        expect(comment.content).to.equal('secret')
      })

      it('should show a secret comment to an admin', async () => {
        const admin = await createUser({ role: Role.Admin })
        await createComment(publicNoticeId, memberId, {
          isSecret: true,
          content: 'secret'
        })

        const [{ comment }] = await getComments(
          publicNoticeId,
          admin.id,
          Role.Admin
        )

        expect(comment.content).to.equal('secret')
      })

      it('should keep a soft-deleted comment with its replies', async () => {
        const deleted = await createComment(publicNoticeId, null, {
          isDeleted: true,
          content: deletedContent
        })
        const reply = await createComment(publicNoticeId, memberId, {
          replyOnId: deleted.id
        })

        const [{ comment, replys }] = await getComments(
          publicNoticeId,
          memberId
        )

        expect(comment).to.include({
          id: deleted.id,
          isDeleted: true,
          content: deletedContent,
          createdById: null,
          createdBy: null
        })
        expect(replys.map(({ id }) => id)).to.deep.equal([reply.id])
      })
    })

    describe('createComment', () => {
      const createCommentAs = (
        userId: number,
        dto: { content?: string; isSecret?: boolean; replyOnId?: number } = {},
        id = privateNoticeId
      ) =>
        service.createComment({
          userId,
          id,
          createCourseNoticeCommentDto: {
            content: 'comment',
            isSecret: false,
            ...dto
          }
        })

      const countComments = () =>
        transaction.courseNoticeComment.count({
          where: { courseNoticeId: privateNoticeId }
        })

      it('should create a comment of 1000 characters', async () => {
        const content = 'a'.repeat(1000)

        const created = await createCommentAs(memberId, { content })

        expect(await findComment(created.id)).to.include({
          content,
          createdById: memberId,
          courseNoticeId: privateNoticeId,
          isSecret: false,
          isDeleted: false,
          replyOnId: null
        })
      })

      it('should throw NotAcceptableException for a comment of 1001 characters', async () => {
        await expect(
          createCommentAs(memberId, { content: 'a'.repeat(1001) })
        ).to.be.rejectedWith(NotAcceptableException)
        expect(await countComments()).to.equal(0)
      })

      it('should create a reply to a comment of the same notice', async () => {
        const parent = await createComment(privateNoticeId, leader.id)

        const reply = await createCommentAs(memberId, { replyOnId: parent.id })

        expect(await findComment(reply.id)).to.include({
          replyOnId: parent.id,
          courseNoticeId: privateNoticeId,
          createdById: memberId
        })
      })

      it('should throw NotAcceptableException for a reply to a reply', async () => {
        const parent = await createComment(privateNoticeId, leader.id)
        const reply = await createComment(privateNoticeId, memberId, {
          replyOnId: parent.id
        })

        await expect(
          createCommentAs(otherMemberId, { replyOnId: reply.id })
        ).to.be.rejectedWith(NotAcceptableException)
        expect(await countComments()).to.equal(2)
      })

      it('should throw EntityNotExistException when the replied comment does not exist', async () => {
        await expect(
          createCommentAs(memberId, { replyOnId: nonexistentId })
        ).to.be.rejectedWith(EntityNotExistException)
        expect(await countComments()).to.equal(0)
      })

      it('should throw ForbiddenAccessException to a non-member on a private notice', async () => {
        await expect(createCommentAs(nonMemberId)).to.be.rejectedWith(
          ForbiddenAccessException
        )
        expect(await countComments()).to.equal(0)
      })

      it('should throw EntityNotExistException when the notice does not exist', async () => {
        await expect(
          createCommentAs(memberId, {}, nonexistentId)
        ).to.be.rejectedWith(EntityNotExistException)
      })
    })

    describe('updateComment', () => {
      const updateCommentAs = (
        userId: number,
        commentId: number,
        id = privateNoticeId
      ) =>
        service.updateComment({
          userId,
          id,
          commentId,
          updateCourseNoticeCommentDto: { content: 'updated', isSecret: true }
        })

      it('should update the content and secrecy of own comment', async () => {
        const { id } = await createComment(privateNoticeId, memberId)

        await updateCommentAs(memberId, id)

        expect(await findComment(id)).to.include({
          content: 'updated',
          isSecret: true
        })
      })

      it('should throw ForbiddenException when the user is not the author', async () => {
        const { id } = await createComment(privateNoticeId, memberId)

        await expect(updateCommentAs(otherMemberId, id)).to.be.rejectedWith(
          ForbiddenException
        )
        expect(await findComment(id)).to.include({
          content: 'comment',
          isSecret: false
        })
      })

      it('should throw EntityNotExistException when the comment does not exist', async () => {
        await expect(
          updateCommentAs(memberId, nonexistentId)
        ).to.be.rejectedWith(EntityNotExistException)
      })

      it('should throw ForbiddenAccessException when the author can no longer access the notice', async () => {
        // The author is not a member, e.g. after leaving the group
        const { id } = await createComment(privateNoticeId, nonMemberId)

        await expect(updateCommentAs(nonMemberId, id)).to.be.rejectedWith(
          ForbiddenAccessException
        )
        expect(await findComment(id)).to.include({
          content: 'comment',
          isSecret: false
        })
      })
    })

    describe('deleteComment', () => {
      const deleteCommentAs = (
        userId: number,
        commentId: number,
        userRole: Role = Role.User,
        id = privateNoticeId
      ) => service.deleteComment({ userId, userRole, id, commentId })

      it('should hard delete own comment without replies', async () => {
        const { id } = await createComment(privateNoticeId, memberId)

        await deleteCommentAs(memberId, id)

        expect(await findComment(id)).to.be.null
      })

      it('should soft delete a comment that has replies', async () => {
        const parent = await createComment(privateNoticeId, memberId)
        const reply = await createComment(privateNoticeId, leader.id, {
          replyOnId: parent.id
        })

        await deleteCommentAs(memberId, parent.id)

        expect(await findComment(parent.id)).to.include({
          isDeleted: true,
          content: deletedContent,
          createdById: null
        })
        expect(await findComment(reply.id)).to.not.be.null
      })

      it('should delete the deleted parent together with its last reply', async () => {
        const parent = await createComment(privateNoticeId, null, {
          isDeleted: true,
          content: deletedContent
        })
        const reply = await createComment(privateNoticeId, memberId, {
          replyOnId: parent.id
        })

        await deleteCommentAs(memberId, reply.id)

        expect(await findComment(parent.id)).to.be.null
        expect(await findComment(reply.id)).to.be.null
      })

      it('should delete only the reply when the deleted parent has other replies', async () => {
        const parent = await createComment(privateNoticeId, null, {
          isDeleted: true,
          content: deletedContent
        })
        const reply = await createComment(privateNoticeId, memberId, {
          replyOnId: parent.id
        })
        const otherReply = await createComment(privateNoticeId, leader.id, {
          replyOnId: parent.id
        })

        await deleteCommentAs(memberId, reply.id)

        expect(await findComment(reply.id)).to.be.null
        expect(await findComment(parent.id)).to.not.be.null
        expect(await findComment(otherReply.id)).to.not.be.null
      })

      it("should allow the group leader to delete another user's comment", async () => {
        const { id } = await createComment(privateNoticeId, memberId)

        await deleteCommentAs(leader.id, id)

        expect(await findComment(id)).to.be.null
      })

      it('should allow an admin outside the group to delete a comment on a private notice', async () => {
        const admin = await createUser({ role: Role.Admin })
        const { id } = await createComment(privateNoticeId, memberId)

        await deleteCommentAs(admin.id, id, Role.Admin)

        expect(await findComment(id)).to.be.null
      })

      it('should throw ForbiddenAccessException when the user is neither the author nor a leader', async () => {
        const { id } = await createComment(privateNoticeId, memberId)

        await expect(deleteCommentAs(otherMemberId, id)).to.be.rejectedWith(
          ForbiddenAccessException
        )
        expect(await findComment(id)).to.not.be.null
      })

      it('should throw ForbiddenAccessException to a non-member on a private notice', async () => {
        const { id } = await createComment(privateNoticeId, leader.id)

        await expect(deleteCommentAs(nonMemberId, id)).to.be.rejectedWith(
          ForbiddenAccessException
        )
        expect(await findComment(id)).to.not.be.null
      })

      it('should throw EntityNotExistException when the comment belongs to another notice', async () => {
        const { id } = await createComment(publicNoticeId, memberId)

        await expect(deleteCommentAs(memberId, id)).to.be.rejectedWith(
          EntityNotExistException
        )
        expect(await findComment(id)).to.not.be.null
      })

      it('should throw EntityNotExistException when the comment does not exist', async () => {
        await expect(
          deleteCommentAs(memberId, nonexistentId)
        ).to.be.rejectedWith(EntityNotExistException)
      })
    })
  })
})
