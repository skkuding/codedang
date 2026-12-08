// Regression tests for parent-reply integrity of course notice comments (GroupService)
import { CACHE_MANAGER } from '@nestjs/cache-manager'
import { NotAcceptableException } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Test, type TestingModule } from '@nestjs/testing'
import { Role, type Prisma } from '@prisma/client'
import { expect } from 'chai'
import * as sinon from 'sinon'
import {
  EntityNotExistException,
  ForbiddenAccessException
} from '@libs/exception'
import {
  PrismaService,
  PrismaTestService,
  type FlatTransactionClient
} from '@libs/prisma'
import { GroupService } from './group.service'

describe('GroupService - Course Notice Comment Integrity', () => {
  let service: GroupService
  let prisma: PrismaTestService
  let transaction: FlatTransactionClient

  const nonexistentId = 999999
  const deletedContent = 'This is a deleted comment.'
  let userSequence = 0

  let leaderId: number
  let memberId: number
  let otherMemberId: number
  let nonMemberId: number
  let groupId: number
  let noticeId: number
  let sameCourseNoticeId: number
  let otherCourseNoticeId: number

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
        username: `notice-comment-test-${userSequence}`,
        password: 'test',
        email: `notice-comment-test-${userSequence}@example.com`,
        role: Role.User,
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
        groupName: 'notice-comment-test-group',
        config: {},
        userGroup: { createMany: { data: members } }
      }
    })
    return group.id
  }

  const createNotice = async function (groupId: number, isPublic = false) {
    const notice = await transaction.courseNotice.create({
      data: { groupId, title: 'test', content: 'test', isPublic }
    })
    return notice.id
  }

  // Writes directly to the DB, bypassing the service, to set up any relation
  const createComment = async function (
    courseNoticeId: number,
    createdById: number | null,
    data: Partial<Prisma.CourseNoticeCommentUncheckedCreateInput> = {}
  ) {
    return await transaction.courseNoticeComment.create({
      data: { courseNoticeId, createdById, content: 'comment', ...data }
    })
  }

  const createDeletedParent = (courseNoticeId: number) =>
    createComment(courseNoticeId, null, {
      isDeleted: true,
      content: deletedContent
    })

  const findComment = (id: number) =>
    transaction.courseNoticeComment.findUnique({ where: { id } })

  const countComments = (courseNoticeId: number) =>
    transaction.courseNoticeComment.count({ where: { courseNoticeId } })

  // memberId and otherMemberId belong to the course of noticeId and sameCourseNoticeId only
  beforeEach(async () => {
    leaderId = (await createUser()).id
    memberId = (await createUser()).id
    otherMemberId = (await createUser()).id
    nonMemberId = (await createUser()).id
    const otherLeaderId = (await createUser()).id

    groupId = await createGroup([
      { userId: leaderId, isGroupLeader: true },
      { userId: memberId, isGroupLeader: false },
      { userId: otherMemberId, isGroupLeader: false }
    ])
    const otherGroupId = await createGroup([
      { userId: otherLeaderId, isGroupLeader: true }
    ])

    noticeId = await createNotice(groupId)
    sameCourseNoticeId = await createNotice(groupId)
    otherCourseNoticeId = await createNotice(otherGroupId)
  })

  describe('getCourseNoticeComments', () => {
    const commentFields = [
      'id',
      'createdById',
      'createdBy',
      'isDeleted',
      'isSecret',
      'replyOnId',
      'content',
      'createdTime',
      'updateTime'
    ]

    const getComments = (
      userId: number,
      {
        id = noticeId,
        userRole = Role.User,
        cursor = null,
        take = 100
      }: {
        id?: number
        userRole?: Role
        cursor?: number | null
        take?: number
      } = {}
    ) => service.getCourseNoticeComments({ id, userId, userRole, cursor, take })

    // [parent id, reply ids] of each thread
    const toThreadIds = (
      threads: Awaited<ReturnType<typeof getComments>>
    ): [number, number[]][] =>
      threads.map(({ comment, replys }) => [
        comment.id,
        replys.map((reply) => reply.id)
      ])

    afterEach(() => {
      sinon.restore()
    })

    it('should return an empty list when the notice has no comments', async () => {
      expect(await getComments(memberId)).to.deep.equal([])
    })

    it('should keep replies with their parent when they are created after later parents', async () => {
      const first = await createComment(noticeId, memberId)
      const second = await createComment(noticeId, memberId)
      const third = await createComment(noticeId, memberId)
      const reply1 = await createComment(noticeId, memberId, {
        replyOnId: first.id
      })
      const reply2 = await createComment(noticeId, memberId, {
        replyOnId: first.id
      })

      const firstPage = await getComments(memberId, { take: 2 })
      const secondPage = await getComments(memberId, {
        take: 2,
        cursor: second.id
      })

      expect(toThreadIds(firstPage)).to.deep.equal([
        [third.id, []],
        [second.id, []]
      ])
      expect(toThreadIds(secondPage)).to.deep.equal([
        [first.id, [reply1.id, reply2.id]]
      ])
    })

    it('should apply take to parent threads, not to records', async () => {
      const older = await createComment(noticeId, memberId)
      const newer = await createComment(noticeId, memberId)
      const latest = await createComment(noticeId, memberId)
      for (const parent of [older, newer, newer, newer]) {
        await createComment(noticeId, memberId, { replyOnId: parent.id })
      }

      const threads = await getComments(memberId, { take: 2 })

      expect(threads.map(({ comment }) => comment.id)).to.deep.equal([
        latest.id,
        newer.id
      ])
      expect(threads[1].replys).to.have.length(3)
    })

    it('should list parents newest first and replies oldest first', async () => {
      const older = await createComment(noticeId, memberId)
      const newer = await createComment(noticeId, memberId)
      const olderReply = await createComment(noticeId, memberId, {
        replyOnId: older.id
      })
      const newerReply = await createComment(noticeId, memberId, {
        replyOnId: newer.id
      })
      const latestReply = await createComment(noticeId, memberId, {
        replyOnId: older.id
      })

      expect(toThreadIds(await getComments(memberId))).to.deep.equal([
        [newer.id, [newerReply.id]],
        [older.id, [olderReply.id, latestReply.id]]
      ])
    })

    it('should return every thread exactly once when paginating by cursor', async () => {
      const parents: number[] = []
      const repliesOf = new Map<number, number[]>()
      for (let i = 0; i < 5; i++) {
        const { id } = await createComment(noticeId, memberId)
        parents.push(id)
        repliesOf.set(id, [])
        // Interleave replies to earlier parents with newer parents
        const target = parents[Math.floor(i / 2)]
        const reply = await createComment(noticeId, memberId, {
          replyOnId: target
        })
        repliesOf.get(target)!.push(reply.id)
      }

      const pages: [number, number[]][][] = []
      let cursor: number | null = null
      for (;;) {
        const page = await getComments(memberId, { take: 2, cursor })
        if (page.length === 0) break
        pages.push(toThreadIds(page))
        cursor = page[page.length - 1].comment.id
      }

      expect(pages.map((page) => page.length)).to.deep.equal([2, 2, 1])
      expect(pages.flat()).to.deep.equal(
        [...parents].reverse().map((id) => [id, repliesOf.get(id)])
      )
    })

    it('should exclude a reply whose parent belongs to another notice', async () => {
      // Legacy cross-notice relation, which the service no longer creates
      const foreignParent = await createComment(sameCourseNoticeId, memberId)
      await createComment(noticeId, memberId, {
        replyOnId: foreignParent.id
      })
      const parent = await createComment(noticeId, memberId)

      expect(toThreadIds(await getComments(memberId))).to.deep.equal([
        [parent.id, []]
      ])
    })

    it('should exclude a reply on another notice from the replies of a parent', async () => {
      const parent = await createComment(noticeId, memberId)
      const reply = await createComment(noticeId, memberId, {
        replyOnId: parent.id
      })
      await createComment(sameCourseNoticeId, memberId, {
        replyOnId: parent.id
      })

      expect(toThreadIds(await getComments(memberId))).to.deep.equal([
        [parent.id, [reply.id]]
      ])
    })

    it('should return the same fields as before for comments and replies', async () => {
      const parent = await createComment(noticeId, memberId)
      await createComment(noticeId, memberId, { replyOnId: parent.id })

      const [thread] = await getComments(memberId)

      expect(thread).to.have.all.keys('comment', 'replys')
      expect(thread.comment).to.have.all.keys(...commentFields)
      expect(thread.replys[0]).to.have.all.keys(...commentFields)
      expect(thread.comment.createdBy).to.have.all.keys('username', 'studentId')
    })

    it('should mask the student id of parent and reply authors', async () => {
      const author = await createUser({ studentId: '2020123456' })
      await transaction.userGroup.create({
        data: { userId: author.id, groupId, isGroupLeader: false }
      })
      const parent = await createComment(noticeId, author.id)
      await createComment(noticeId, author.id, { replyOnId: parent.id })

      const [{ comment, replys }] = await getComments(memberId)

      for (const item of [comment, replys[0]]) {
        expect(item.createdBy).to.deep.equal({
          username: author.username,
          studentId: '2020######'
        })
      }
    })

    describe('secret comments', () => {
      beforeEach(async () => {
        const parent = await createComment(noticeId, memberId, {
          isSecret: true,
          content: 'secret parent'
        })
        await createComment(noticeId, memberId, {
          replyOnId: parent.id,
          isSecret: true,
          content: 'secret reply'
        })
      })

      const contentsSeenBy = async (
        userId: number,
        options: Parameters<typeof getComments>[1] = {}
      ) => {
        const [{ comment, replys }] = await getComments(userId, options)
        return [comment.content, replys[0].content]
      }

      it('should hide the content but keep the author from other members', async () => {
        const [{ comment, replys }] = await getComments(otherMemberId)

        expect([comment.content, replys[0].content]).to.deep.equal(['', ''])
        expect(comment.createdById).to.equal(memberId)
        expect(comment.createdBy).to.not.be.null
        expect(replys[0].createdBy).to.not.be.null
      })

      it('should show the content to its author', async () => {
        expect(await contentsSeenBy(memberId)).to.deep.equal([
          'secret parent',
          'secret reply'
        ])
      })

      it('should show the content to the group leader', async () => {
        expect(await contentsSeenBy(leaderId)).to.deep.equal([
          'secret parent',
          'secret reply'
        ])
      })

      it('should show the content to an admin on a public notice', async () => {
        const admin = await createUser({ role: Role.Admin })
        const publicNoticeId = await createNotice(groupId, true)
        const parent = await createComment(publicNoticeId, memberId, {
          isSecret: true,
          content: 'secret parent'
        })
        await createComment(publicNoticeId, memberId, {
          replyOnId: parent.id,
          isSecret: true,
          content: 'secret reply'
        })

        expect(
          await contentsSeenBy(admin.id, {
            id: publicNoticeId,
            userRole: Role.Admin
          })
        ).to.deep.equal(['secret parent', 'secret reply'])
      })
    })

    it('should return a soft-deleted parent together with its replies', async () => {
      const parent = await createDeletedParent(noticeId)
      const reply = await createComment(noticeId, memberId, {
        replyOnId: parent.id
      })

      const [{ comment, replys }] = await getComments(memberId)

      expect(comment).to.include({
        id: parent.id,
        isDeleted: true,
        content: deletedContent,
        createdById: null,
        createdBy: null
      })
      expect(replys.map(({ id }) => id)).to.deep.equal([reply.id])
    })

    it('should return the comments of a public notice to a non-member', async () => {
      const publicNoticeId = await createNotice(groupId, true)
      const parent = await createComment(publicNoticeId, memberId)

      const threads = await getComments(nonMemberId, { id: publicNoticeId })

      expect(toThreadIds(threads)).to.deep.equal([[parent.id, []]])
    })

    it('should throw ForbiddenAccessException to a non-member on a private notice before reading comments', async () => {
      await createComment(noticeId, memberId)
      // Prisma model delegates cannot be wrapped by sinon, so intercept the delegate instead
      const findMany = sinon.spy(
        (args: Prisma.CourseNoticeCommentFindManyArgs) =>
          transaction.courseNoticeComment.findMany(args)
      )
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(service as any).prisma = new Proxy(transaction, {
        get: (target, key) =>
          key === 'courseNoticeComment'
            ? { findMany }
            : Reflect.get(target, key)
      })

      await expect(getComments(nonMemberId)).to.be.rejectedWith(
        ForbiddenAccessException
      )
      expect(findMany.called).to.be.false

      await getComments(memberId)
      expect(findMany.calledOnce).to.be.true
    })
  })

  describe('createComment', () => {
    const replyAsMember = (replyOnId: number) =>
      service.createComment({
        userId: memberId,
        id: noticeId,
        createCourseNoticeCommentDto: {
          content: 'reply',
          isSecret: false,
          replyOnId
        }
      })

    it('should create a reply to a comment of the same notice', async () => {
      const parent = await createComment(noticeId, memberId)

      const reply = await replyAsMember(parent.id)

      expect(reply).to.include({
        replyOnId: parent.id,
        courseNoticeId: noticeId,
        createdById: memberId
      })
    })

    it('should throw EntityNotExistException for a parent on another notice of the same course without creating a reply', async () => {
      const parent = await createComment(sameCourseNoticeId, memberId)

      await expect(replyAsMember(parent.id)).to.be.rejectedWith(
        EntityNotExistException
      )
      expect(await countComments(noticeId)).to.equal(0)
      expect(await countComments(sameCourseNoticeId)).to.equal(1)
    })

    it('should throw EntityNotExistException for a parent on a notice of another course without creating a reply', async () => {
      const parent = await createComment(otherCourseNoticeId, null)

      await expect(replyAsMember(parent.id)).to.be.rejectedWith(
        EntityNotExistException
      )
      expect(await countComments(noticeId)).to.equal(0)
      expect(await countComments(otherCourseNoticeId)).to.equal(1)
    })

    it('should throw EntityNotExistException when the parent does not exist', async () => {
      await expect(replyAsMember(nonexistentId)).to.be.rejectedWith(
        EntityNotExistException
      )
      expect(await countComments(noticeId)).to.equal(0)
    })

    it('should throw NotAcceptableException for a reply to a reply', async () => {
      const parent = await createComment(noticeId, memberId)
      const reply = await createComment(noticeId, memberId, {
        replyOnId: parent.id
      })

      await expect(replyAsMember(reply.id)).to.be.rejectedWith(
        NotAcceptableException
      )
      expect(await countComments(noticeId)).to.equal(2)
    })
  })

  describe('deleteComment', () => {
    const deleteAsMember = (commentId: number) =>
      service.deleteComment({
        userId: memberId,
        userRole: Role.User,
        id: noticeId,
        commentId
      })

    it('should delete only the reply and keep the parent unchanged when the parent belongs to another notice', async () => {
      // Legacy cross-notice relation, which the service no longer creates
      const parent = await createDeletedParent(sameCourseNoticeId)
      const reply = await createComment(noticeId, memberId, {
        replyOnId: parent.id
      })

      await deleteAsMember(reply.id)

      expect(await findComment(reply.id)).to.be.null
      expect(await findComment(parent.id)).to.deep.equal(parent)
    })

    it('should delete the deleted parent together with its last reply on the same notice', async () => {
      const parent = await createDeletedParent(noticeId)
      const reply = await createComment(noticeId, memberId, {
        replyOnId: parent.id
      })

      await deleteAsMember(reply.id)

      expect(await findComment(reply.id)).to.be.null
      expect(await findComment(parent.id)).to.be.null
    })

    it('should delete only the reply when the deleted parent has another reply', async () => {
      const parent = await createDeletedParent(noticeId)
      const reply = await createComment(noticeId, memberId, {
        replyOnId: parent.id
      })
      const otherReply = await createComment(noticeId, null, {
        replyOnId: parent.id
      })

      await deleteAsMember(reply.id)

      expect(await findComment(reply.id)).to.be.null
      expect(await findComment(parent.id)).to.deep.equal(parent)
      expect(await findComment(otherReply.id)).to.deep.equal(otherReply)
    })
  })
})
