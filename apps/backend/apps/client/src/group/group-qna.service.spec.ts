// Tests for the course QnA methods of CourseService (group.service.ts)
import { Test, type TestingModule } from '@nestjs/testing'
import {
  GroupType,
  Level,
  QnACategory,
  Role,
  type Prisma
} from '@prisma/client'
import { expect } from 'chai'
import {
  EntityNotExistException,
  ForbiddenAccessException,
  UnprocessableDataException
} from '@libs/exception'
import {
  PrismaService,
  PrismaTestService,
  type FlatTransactionClient
} from '@libs/prisma'
import type { GetCourseQnAsFilterDto } from './dto/qna.dto'
import { CourseService } from './group.service'

describe('CourseService - Course QnA', () => {
  let service: CourseService
  let prisma: PrismaTestService
  let transaction: FlatTransactionClient

  const nonexistentId = 999999
  let userSequence = 0

  let leader: { id: number; username: string }
  let author: { id: number; username: string }
  let member: { id: number; username: string }
  let nonMember: { id: number; username: string }
  let courseId: number
  let otherCourseId: number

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

  after(async () => {
    await prisma.$disconnect()
  })

  afterEach(async () => {
    await transaction.$rollback()
  })

  const createUser = async function (
    data: Pick<Prisma.UserCreateInput, 'role'> = {}
  ) {
    userSequence++
    return await transaction.user.create({
      data: {
        username: `qna-test-${userSequence}`,
        nickname: `qna-test-${userSequence}`,
        password: 'test',
        email: `qna-test-${userSequence}@example.com`,
        ...data
      },
      select: { id: true, username: true }
    })
  }

  // Same shape as the admin createCourse: Course type, join config and courseInfo
  const createCourse = async function (
    members: Prisma.UserGroupCreateManyGroupInput[]
  ) {
    const group = await transaction.group.create({
      data: {
        groupName: 'qna-test-course',
        groupType: GroupType.Course,
        config: {
          showOnList: true,
          allowJoinFromSearch: true,
          allowJoinWithURL: false,
          requireApprovalBeforeJoin: true
        },
        courseInfo: {
          create: {
            courseNum: 'QNA0001',
            professor: 'professor',
            semester: '2026 Fall'
          }
        },
        userGroup: { createMany: { data: members } }
      }
    })
    return group.id
  }

  const createQnA = async function (
    qnaGroupId: number,
    order: number,
    data: Partial<Prisma.CourseQnAUncheckedCreateInput> = {}
  ) {
    return await transaction.courseQnA.create({
      data: {
        groupId: qnaGroupId,
        order,
        createdById: author.id,
        title: `qna ${order}`,
        content: 'qna content',
        ...data
      }
    })
  }

  const createComment = async function (
    courseQnAId: number,
    order: number,
    data: Partial<Prisma.CourseQnACommentUncheckedCreateInput> = {}
  ) {
    return await transaction.courseQnAComment.create({
      data: {
        courseQnAId,
        order,
        createdById: author.id,
        content: `comment ${order}`,
        ...data
      }
    })
  }

  const createProblem = async function () {
    return await transaction.problem.create({
      data: {
        title: 'qna-test-problem',
        description: '',
        inputDescription: '',
        outputDescription: '',
        hint: '',
        timeLimit: 1000,
        memoryLimit: 128,
        difficulty: Level.Level1,
        source: '',
        visibleLockTime: new Date('2099-01-01')
      }
    })
  }

  const createAssignmentWithProblem = async function (
    assignmentGroupId: number,
    data: Partial<Prisma.AssignmentUncheckedCreateInput> = {}
  ) {
    const problem = await createProblem()
    const assignment = await transaction.assignment.create({
      data: {
        groupId: assignmentGroupId,
        title: 'qna-test-assignment',
        description: '',
        startTime: new Date('2026-01-01'),
        endTime: new Date('2099-01-01'),
        ...data
      }
    })
    await transaction.assignmentProblem.create({
      data: { order: 0, assignmentId: assignment.id, problemId: problem.id }
    })
    return { assignment, problemId: problem.id }
  }

  const countQnAs = async (qnaGroupId: number) =>
    await transaction.courseQnA.count({ where: { groupId: qnaGroupId } })

  const getReadBy = async (id: number) =>
    (
      await transaction.courseQnA.findUniqueOrThrow({
        where: { id },
        select: { readBy: true }
      })
    ).readBy

  // courseId: leader + author + member, otherCourseId: leader only, nonMember belongs to neither
  beforeEach(async () => {
    leader = await createUser()
    author = await createUser()
    member = await createUser()
    nonMember = await createUser()
    courseId = await createCourse([
      { userId: leader.id, isGroupLeader: true },
      { userId: author.id, isGroupLeader: false },
      { userId: member.id, isGroupLeader: false }
    ])
    otherCourseId = await createCourse([
      { userId: leader.id, isGroupLeader: true }
    ])
  })

  describe('createCourseQnA', () => {
    const data = { title: 'question', content: 'question content' }

    it('should create a general QnA for a course member', async () => {
      const qna = await service.createCourseQnA(author.id, courseId, data)

      expect(qna).to.deep.include({
        order: 1,
        title: data.title,
        content: data.content,
        isPrivate: false,
        isResolved: false,
        category: QnACategory.General,
        problemId: null,
        readBy: [author.id],
        createdBy: { username: author.username },
        assignmentId: null,
        assignmentTitle: null,
        isExercise: null
      })
      expect(qna).to.not.have.property('assignment')

      const saved = await transaction.courseQnA.findUniqueOrThrow({
        where: { id: qna.id }
      })
      expect(saved).to.deep.include({
        groupId: courseId,
        createdById: author.id,
        assignmentId: null
      })
    })

    it('should let a course leader create a private QnA', async () => {
      const qna = await service.createCourseQnA(leader.id, courseId, {
        ...data,
        isPrivate: true
      })

      expect(qna.isPrivate).to.be.true
      expect(qna.readBy).to.deep.equal([leader.id])
    })

    it('should assign the next order within each course independently', async () => {
      await createQnA(otherCourseId, 5)

      const first = await service.createCourseQnA(author.id, courseId, data)
      const second = await service.createCourseQnA(member.id, courseId, data)
      const other = await service.createCourseQnA(
        leader.id,
        otherCourseId,
        data
      )

      expect([first.order, second.order, other.order]).to.deep.equal([1, 2, 6])
    })

    it('should create a problem QnA linked to an assignment of the course', async () => {
      const { assignment, problemId } = await createAssignmentWithProblem(
        courseId,
        { title: 'exercise 1', isExercise: true }
      )

      const qna = await service.createCourseQnA(
        author.id,
        courseId,
        data,
        problemId,
        assignment.id
      )

      expect(qna).to.deep.include({
        category: QnACategory.Problem,
        problemId,
        assignmentId: assignment.id,
        assignmentTitle: 'exercise 1',
        isExercise: true
      })
    })

    it('should throw UnprocessableDataException when only problemId is given', async () => {
      const { problemId } = await createAssignmentWithProblem(courseId)

      await expect(
        service.createCourseQnA(author.id, courseId, data, problemId)
      ).to.be.rejectedWith(UnprocessableDataException)
      expect(await countQnAs(courseId)).to.equal(0)
    })

    it('should throw UnprocessableDataException when only assignmentId is given', async () => {
      const { assignment } = await createAssignmentWithProblem(courseId)

      await expect(
        service.createCourseQnA(
          author.id,
          courseId,
          data,
          undefined,
          assignment.id
        )
      ).to.be.rejectedWith(UnprocessableDataException)
      expect(await countQnAs(courseId)).to.equal(0)
    })

    it('should throw EntityNotExistException when the course does not exist', async () => {
      await expect(
        service.createCourseQnA(author.id, nonexistentId, data)
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should throw ForbiddenAccessException for a non-member', async () => {
      await expect(
        service.createCourseQnA(nonMember.id, courseId, data)
      ).to.be.rejectedWith(ForbiddenAccessException)
      expect(await countQnAs(courseId)).to.equal(0)
    })

    it('should throw EntityNotExistException when the problem is not in the assignment', async () => {
      const { assignment } = await createAssignmentWithProblem(courseId)
      const otherProblem = await createProblem()

      await expect(
        service.createCourseQnA(
          author.id,
          courseId,
          data,
          otherProblem.id,
          assignment.id
        )
      ).to.be.rejectedWith(EntityNotExistException)
      expect(await countQnAs(courseId)).to.equal(0)
    })

    it('should throw EntityNotExistException when the assignment belongs to another course', async () => {
      const { assignment, problemId } =
        await createAssignmentWithProblem(otherCourseId)

      await expect(
        service.createCourseQnA(
          author.id,
          courseId,
          data,
          problemId,
          assignment.id
        )
      ).to.be.rejectedWith(EntityNotExistException)
      expect(await countQnAs(courseId)).to.equal(0)
    })

    it('should not create a general QnA when problemId and assignmentId are both 0', async () => {
      await expect(
        service.createCourseQnA(author.id, courseId, data, 0, 0)
      ).to.be.rejectedWith(EntityNotExistException)
      expect(await countQnAs(courseId)).to.equal(0)
    })

    it('should not create a QnA when problemId is 0 with a valid assignmentId', async () => {
      const { assignment } = await createAssignmentWithProblem(courseId)

      await expect(
        service.createCourseQnA(author.id, courseId, data, 0, assignment.id)
      ).to.be.rejectedWith(EntityNotExistException)
      expect(await countQnAs(courseId)).to.equal(0)
    })

    it('should not create a QnA when assignmentId is 0 with a valid problemId', async () => {
      const { problemId } = await createAssignmentWithProblem(courseId)

      await expect(
        service.createCourseQnA(author.id, courseId, data, problemId, 0)
      ).to.be.rejectedWith(EntityNotExistException)
      expect(await countQnAs(courseId)).to.equal(0)
    })
  })

  describe('getCourseQnA', () => {
    it('should return the QnA with ordered comments and flattened assignment info', async () => {
      const { assignment, problemId } = await createAssignmentWithProblem(
        courseId,
        { title: 'assignment 1' }
      )
      const qna = await createQnA(courseId, 1, {
        category: QnACategory.Problem,
        problemId,
        assignmentId: assignment.id
      })
      await createComment(qna.id, 2, { createdById: leader.id })
      await createComment(qna.id, 1)

      const result = await service.getCourseQnA(member.id, courseId, 1)

      expect(result).to.deep.include({
        id: qna.id,
        order: 1,
        title: qna.title,
        content: qna.content,
        isPrivate: false,
        isResolved: false,
        category: QnACategory.Problem,
        problemId,
        createdById: author.id,
        createdBy: { username: author.username },
        assignmentId: assignment.id,
        assignmentTitle: 'assignment 1',
        isExercise: false
      })
      expect(result).to.not.have.any.keys('readBy', 'assignment')
      expect(
        result.comments.map(({ order, createdBy }) => ({ order, createdBy }))
      ).to.deep.equal([
        { order: 1, createdBy: { username: author.username } },
        { order: 2, createdBy: { username: leader.username } }
      ])
    })

    it('should return null assignment info for a general QnA', async () => {
      await createQnA(courseId, 1)

      const result = await service.getCourseQnA(member.id, courseId, 1)

      expect(result).to.deep.include({
        assignmentId: null,
        assignmentTitle: null,
        isExercise: null,
        comments: []
      })
    })

    it('should add the reader to readBy once and keep existing readers', async () => {
      const qna = await createQnA(courseId, 1, { readBy: [author.id] })

      await service.getCourseQnA(member.id, courseId, 1)
      await service.getCourseQnA(member.id, courseId, 1)

      // readBy is only used for membership checks, so order is not part of the contract
      expect(await getReadBy(qna.id)).to.have.members([author.id, member.id])
    })

    it('should let the author read their private QnA', async () => {
      const qna = await createQnA(courseId, 1, { isPrivate: true })

      const result = await service.getCourseQnA(author.id, courseId, 1)

      expect(result.id).to.equal(qna.id)
    })

    it('should let a course leader read a private QnA', async () => {
      const qna = await createQnA(courseId, 1, {
        isPrivate: true,
        readBy: [author.id]
      })

      const result = await service.getCourseQnA(leader.id, courseId, 1)

      expect(result.id).to.equal(qna.id)
      expect(await getReadBy(qna.id)).to.have.members([author.id, leader.id])
    })

    it('should throw ForbiddenAccessException for another member on a private QnA without marking it read', async () => {
      const qna = await createQnA(courseId, 1, {
        isPrivate: true,
        readBy: [author.id]
      })

      await expect(
        service.getCourseQnA(member.id, courseId, 1)
      ).to.be.rejectedWith(ForbiddenAccessException)
      expect(await getReadBy(qna.id)).to.deep.equal([author.id])
    })

    it('should let an anonymous user read a public QnA without changing readBy', async () => {
      const qna = await createQnA(courseId, 1, { readBy: [author.id] })

      const result = await service.getCourseQnA(null, courseId, 1)

      expect(result.id).to.equal(qna.id)
      expect(await getReadBy(qna.id)).to.deep.equal([author.id])
    })

    it('should throw ForbiddenAccessException for an anonymous user on a private QnA', async () => {
      const qna = await createQnA(courseId, 1, {
        isPrivate: true,
        readBy: [author.id]
      })

      await expect(service.getCourseQnA(null, courseId, 1)).to.be.rejectedWith(
        ForbiddenAccessException
      )
      expect(await getReadBy(qna.id)).to.deep.equal([author.id])
    })

    it('should throw EntityNotExistException when the QnA does not exist', async () => {
      await expect(
        service.getCourseQnA(member.id, courseId, nonexistentId)
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should throw EntityNotExistException when the course does not exist', async () => {
      await expect(
        service.getCourseQnA(member.id, nonexistentId, 1)
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should not return a QnA of another course with the same order', async () => {
      const other = await createQnA(otherCourseId, 7, { readBy: [] })

      await expect(
        service.getCourseQnA(member.id, courseId, 7)
      ).to.be.rejectedWith(EntityNotExistException)
      expect(await getReadBy(other.id)).to.deep.equal([])
    })
  })

  describe('getCourseQnAs', () => {
    const noFilter: GetCourseQnAsFilterDto = {}
    const take = 10

    const getIds = async (
      userId: number,
      filter: GetCourseQnAsFilterDto = noFilter,
      cursor: number | null = null,
      pageSize = take
    ) =>
      (
        await service.getCourseQnAs(userId, courseId, filter, cursor, pageSize)
      ).map(({ id }) => id)

    it("should show public QnAs and the member's own private QnAs only", async () => {
      const publicQnA = await createQnA(courseId, 1)
      await createQnA(courseId, 2, { isPrivate: true })
      const ownPrivate = await createQnA(courseId, 3, {
        isPrivate: true,
        createdById: member.id
      })
      await createQnA(otherCourseId, 1)

      expect(await getIds(member.id)).to.deep.equal([
        ownPrivate.id,
        publicQnA.id
      ])
    })

    it('should show only public QnAs to an anonymous user and mark them as read', async () => {
      const publicQnA = await createQnA(courseId, 1, { readBy: [] })
      await createQnA(courseId, 2, { isPrivate: true })
      await createQnA(otherCourseId, 1)

      const result = await service.getCourseQnAs(
        null,
        courseId,
        noFilter,
        null,
        take
      )

      expect(result.map(({ id, isRead }) => ({ id, isRead }))).to.deep.equal([
        { id: publicQnA.id, isRead: true }
      ])
    })

    it('should show every QnA of the course, including private ones, to a course leader', async () => {
      const first = await createQnA(courseId, 1)
      const second = await createQnA(courseId, 2, { isPrivate: true })
      const third = await createQnA(courseId, 3, {
        isPrivate: true,
        createdById: member.id
      })
      await createQnA(otherCourseId, 1, { isPrivate: true })

      expect(await getIds(leader.id)).to.deep.equal([
        third.id,
        second.id,
        first.id
      ])
    })

    it('should filter by answered state', async () => {
      const resolved = await createQnA(courseId, 1, { isResolved: true })
      const unresolved = await createQnA(courseId, 2)

      expect(await getIds(member.id, { isAnswered: true })).to.deep.equal([
        resolved.id
      ])
      expect(await getIds(member.id, { isAnswered: false })).to.deep.equal([
        unresolved.id
      ])
      expect(await getIds(member.id, noFilter)).to.deep.equal([
        unresolved.id,
        resolved.id
      ])
    })

    describe('category filter', () => {
      let general: { id: number }
      let problem1: { id: number }
      let problem2: { id: number }
      let problemId1: number

      beforeEach(async () => {
        const first = await createAssignmentWithProblem(courseId)
        const second = await createAssignmentWithProblem(courseId)
        problemId1 = first.problemId
        general = await createQnA(courseId, 1)
        problem1 = await createQnA(courseId, 2, {
          category: QnACategory.Problem,
          problemId: first.problemId,
          assignmentId: first.assignment.id
        })
        problem2 = await createQnA(courseId, 3, {
          category: QnACategory.Problem,
          problemId: second.problemId,
          assignmentId: second.assignment.id
        })
      })

      it('should return only general QnAs and ignore problemIds', async () => {
        expect(
          await getIds(member.id, {
            categories: [QnACategory.General],
            problemIds: [problemId1]
          })
        ).to.deep.equal([general.id])
      })

      it('should return problem QnAs of the given problems only', async () => {
        expect(
          await getIds(member.id, {
            categories: [QnACategory.Problem],
            problemIds: [problemId1]
          })
        ).to.deep.equal([problem1.id])
      })

      it('should return every problem QnA when problemIds is not given', async () => {
        expect(
          await getIds(member.id, { categories: [QnACategory.Problem] })
        ).to.deep.equal([problem2.id, problem1.id])
      })

      it('should combine both categories with problemIds under visibility and course restrictions', async () => {
        const ownPrivateProblem1 = await createQnA(courseId, 4, {
          category: QnACategory.Problem,
          problemId: problemId1,
          isPrivate: true,
          createdById: member.id
        })
        // Hidden: another user's private QnAs and QnAs of another course
        await createQnA(courseId, 5, { isPrivate: true })
        await createQnA(courseId, 6, {
          category: QnACategory.Problem,
          problemId: problemId1,
          isPrivate: true
        })
        await createQnA(otherCourseId, 1)
        await createQnA(otherCourseId, 2, {
          category: QnACategory.Problem,
          problemId: problemId1
        })

        expect(
          await getIds(member.id, {
            categories: [QnACategory.General, QnACategory.Problem],
            problemIds: [problemId1]
          })
        ).to.deep.equal([ownPrivateProblem1.id, problem1.id, general.id])
      })

      it('should return all categories when categories is not given', async () => {
        expect(await getIds(member.id)).to.deep.equal([
          problem2.id,
          problem1.id,
          general.id
        ])
      })
    })

    it('should search titles case-insensitively without matching content', async () => {
      const matched = await createQnA(courseId, 1, {
        title: 'Recursion Question'
      })
      await createQnA(courseId, 2, {
        title: 'other',
        content: 'about recursion'
      })

      expect(await getIds(member.id, { search: 'RECURSION' })).to.deep.equal([
        matched.id
      ])
    })

    it('should traverse every visible QnA by cursor without duplicates or gaps', async () => {
      const visibleIds: number[] = []
      for (let order = 1; order <= 7; order++) {
        // Private QnAs of another user are interleaved and must be skipped
        const isHidden = order % 3 === 0
        const qna = await createQnA(courseId, order, { isPrivate: isHidden })
        if (!isHidden) visibleIds.push(qna.id)
      }

      const pages: number[][] = []
      let cursor: number | null = null
      for (let i = 0; i < 10; i++) {
        const page = await getIds(member.id, noFilter, cursor, 2)
        pages.push(page)
        if (page.length === 0) break
        cursor = page[page.length - 1]
      }

      const expected = [...visibleIds].reverse()
      expect(pages).to.deep.equal([
        expected.slice(0, 2),
        expected.slice(2, 4),
        expected.slice(4, 5),
        []
      ])
    })

    it('should map read state, comment count and assignment info', async () => {
      const { assignment, problemId } = await createAssignmentWithProblem(
        courseId,
        { title: 'assignment 1' }
      )
      const read = await createQnA(courseId, 1, {
        readBy: [author.id, member.id],
        category: QnACategory.Problem,
        problemId,
        assignmentId: assignment.id
      })
      const unread = await createQnA(courseId, 2, { readBy: [author.id] })
      await createComment(read.id, 1)
      await createComment(read.id, 2)

      const result = await service.getCourseQnAs(
        member.id,
        courseId,
        noFilter,
        null,
        take
      )

      expect(result).to.have.length(2)
      const [unreadResult, readResult] = result
      expect(unreadResult).to.deep.include({
        id: unread.id,
        isRead: false,
        // eslint-disable-next-line @typescript-eslint/naming-convention
        _count: { comments: 0 },
        createdBy: { username: author.username },
        assignmentId: null,
        assignmentTitle: null,
        isExercise: null
      })
      expect(readResult).to.deep.include({
        id: read.id,
        isRead: true,
        // eslint-disable-next-line @typescript-eslint/naming-convention
        _count: { comments: 2 },
        assignmentId: assignment.id,
        assignmentTitle: 'assignment 1',
        isExercise: false
      })
      for (const qna of result) {
        expect(qna).to.not.have.any.keys('readBy', 'assignment', 'content')
      }
    })

    it('should throw EntityNotExistException when the course does not exist', async () => {
      await expect(
        service.getCourseQnAs(member.id, nonexistentId, noFilter, null, take)
      ).to.be.rejectedWith(EntityNotExistException)
    })
  })

  const findQnA = async (id: number) =>
    await transaction.courseQnA.findUnique({
      where: { id },
      select: {
        groupId: true,
        order: true,
        title: true,
        content: true,
        isPrivate: true,
        isResolved: true,
        readBy: true,
        createdById: true
      }
    })

  const findComments = async (courseQnAId: number) =>
    await transaction.courseQnAComment.findMany({
      where: { courseQnAId },
      orderBy: { order: 'asc' },
      select: {
        order: true,
        content: true,
        createdById: true,
        isCourseStaff: true
      }
    })

  describe('updateCourseQnA', () => {
    it('should let the author update title, content and privacy', async () => {
      const qna = await createQnA(courseId, 1, {
        isResolved: true,
        readBy: [author.id, member.id]
      })

      const result = await service.updateCourseQnA(author.id, courseId, 1, {
        title: 'updated title',
        content: 'updated content',
        isPrivate: true
      })

      expect(result).to.deep.include({
        id: qna.id,
        title: 'updated title',
        content: 'updated content',
        isPrivate: true
      })
      const saved = await findQnA(qna.id)
      expect(saved).to.deep.include({
        groupId: courseId,
        order: 1,
        title: 'updated title',
        content: 'updated content',
        isPrivate: true,
        isResolved: true,
        createdById: author.id
      })
      expect(saved?.readBy).to.have.members([author.id, member.id])
    })

    it('should keep the fields that are not given', async () => {
      const qna = await createQnA(courseId, 1, {
        content: 'original content',
        isPrivate: true
      })

      await service.updateCourseQnA(author.id, courseId, 1, {
        title: 'updated title'
      })

      expect(await findQnA(qna.id)).to.deep.include({
        title: 'updated title',
        content: 'original content',
        isPrivate: true
      })
    })

    it('should throw ForbiddenAccessException for another member without changing the QnA', async () => {
      const qna = await createQnA(courseId, 1)
      const before = await findQnA(qna.id)

      await expect(
        service.updateCourseQnA(member.id, courseId, 1, { title: 'hacked' })
      ).to.be.rejectedWith(ForbiddenAccessException)
      expect(await findQnA(qna.id)).to.deep.equal(before)
    })

    it('should throw ForbiddenAccessException for a course leader who is not the author', async () => {
      const qna = await createQnA(courseId, 1)
      const before = await findQnA(qna.id)

      await expect(
        service.updateCourseQnA(leader.id, courseId, 1, { title: 'edited' })
      ).to.be.rejectedWith(ForbiddenAccessException)
      expect(await findQnA(qna.id)).to.deep.equal(before)
    })

    it('should throw ForbiddenAccessException for a non-member without changing the QnA', async () => {
      const qna = await createQnA(courseId, 1)
      const before = await findQnA(qna.id)

      await expect(
        service.updateCourseQnA(nonMember.id, courseId, 1, { title: 'hacked' })
      ).to.be.rejectedWith(ForbiddenAccessException)
      expect(await findQnA(qna.id)).to.deep.equal(before)
    })

    it('should throw EntityNotExistException when the QnA does not exist', async () => {
      await expect(
        service.updateCourseQnA(author.id, courseId, nonexistentId, {
          title: 'updated'
        })
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should throw EntityNotExistException when the course does not exist', async () => {
      await expect(
        service.updateCourseQnA(author.id, nonexistentId, 1, {
          title: 'updated'
        })
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should not update a QnA of another course with the same order', async () => {
      const other = await createQnA(otherCourseId, 7)
      const before = await findQnA(other.id)

      await expect(
        service.updateCourseQnA(author.id, courseId, 7, { title: 'updated' })
      ).to.be.rejectedWith(EntityNotExistException)
      expect(await findQnA(other.id)).to.deep.equal(before)
    })
  })

  describe('deleteCourseQnA', () => {
    it('should let the author delete the QnA together with its comments', async () => {
      const qna = await createQnA(courseId, 1)
      await createComment(qna.id, 1)
      await createComment(qna.id, 2, { createdById: leader.id })

      const result = await service.deleteCourseQnA(author.id, courseId, 1)

      expect(result.id).to.equal(qna.id)
      expect(await findQnA(qna.id)).to.be.null
      expect(await findComments(qna.id)).to.deep.equal([])
    })

    it("should let a course leader delete another user's QnA", async () => {
      const qna = await createQnA(courseId, 1)
      await createComment(qna.id, 1)

      await service.deleteCourseQnA(leader.id, courseId, 1)

      expect(await findQnA(qna.id)).to.be.null
      expect(await findComments(qna.id)).to.deep.equal([])
    })

    it('should keep the QnA and comments of another course with the same order', async () => {
      const qna = await createQnA(courseId, 1)
      await createComment(qna.id, 1)
      const other = await createQnA(otherCourseId, 1)
      await createComment(other.id, 1)
      const otherBefore = await findQnA(other.id)
      const otherCommentsBefore = await findComments(other.id)

      await service.deleteCourseQnA(author.id, courseId, 1)

      expect(await findQnA(qna.id)).to.be.null
      expect(await findQnA(other.id)).to.deep.equal(otherBefore)
      expect(await findComments(other.id)).to.deep.equal(otherCommentsBefore)
    })

    it('should throw ForbiddenAccessException for another member without deleting anything', async () => {
      const qna = await createQnA(courseId, 1)
      await createComment(qna.id, 1)
      const before = await findQnA(qna.id)
      const commentsBefore = await findComments(qna.id)

      await expect(
        service.deleteCourseQnA(member.id, courseId, 1)
      ).to.be.rejectedWith(ForbiddenAccessException)
      expect(await findQnA(qna.id)).to.deep.equal(before)
      expect(await findComments(qna.id)).to.deep.equal(commentsBefore)
    })

    it('should throw ForbiddenAccessException for a non-member without deleting anything', async () => {
      const qna = await createQnA(courseId, 1)
      const before = await findQnA(qna.id)

      await expect(
        service.deleteCourseQnA(nonMember.id, courseId, 1)
      ).to.be.rejectedWith(ForbiddenAccessException)
      expect(await findQnA(qna.id)).to.deep.equal(before)
    })

    it('should throw EntityNotExistException when the QnA does not exist', async () => {
      await expect(
        service.deleteCourseQnA(author.id, courseId, nonexistentId)
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should throw EntityNotExistException when the course does not exist', async () => {
      await expect(
        service.deleteCourseQnA(author.id, nonexistentId, 1)
      ).to.be.rejectedWith(EntityNotExistException)
    })
  })

  describe('createCourseQnAComment', () => {
    // Authorization of non-members and private QnAs is covered by #3927

    it('should create a member comment and mark the QnA unresolved and unread by others', async () => {
      const qna = await createQnA(courseId, 1, {
        isResolved: true,
        readBy: [author.id, leader.id, member.id]
      })

      const comment = await service.createCourseQnAComment(
        member.id,
        courseId,
        1,
        'member comment'
      )

      expect(comment).to.deep.include({
        courseQnAId: qna.id,
        order: 1,
        content: 'member comment',
        createdById: member.id,
        isCourseStaff: false
      })
      expect(await findQnA(qna.id)).to.deep.include({
        isResolved: false,
        readBy: [member.id]
      })
    })

    it('should create a leader comment as course staff and resolve the QnA', async () => {
      const qna = await createQnA(courseId, 1, {
        readBy: [author.id, member.id]
      })

      const comment = await service.createCourseQnAComment(
        leader.id,
        courseId,
        1,
        'answer'
      )

      expect(comment).to.deep.include({
        order: 1,
        createdById: leader.id,
        isCourseStaff: true
      })
      expect(await findQnA(qna.id)).to.deep.include({
        isResolved: true,
        readBy: [leader.id]
      })
    })

    it('should let the author comment on their own QnA', async () => {
      const qna = await createQnA(courseId, 1)

      await service.createCourseQnAComment(author.id, courseId, 1, 'follow up')

      expect(await findComments(qna.id)).to.deep.equal([
        {
          order: 1,
          content: 'follow up',
          createdById: author.id,
          isCourseStaff: false
        }
      ])
    })

    it('should number comments independently for each QnA', async () => {
      const first = await createQnA(courseId, 1)
      const second = await createQnA(courseId, 2)
      for (let order = 1; order <= 3; order++) {
        await createComment(first.id, order)
      }

      const secondComment = await service.createCourseQnAComment(
        member.id,
        courseId,
        2,
        'first comment of the second QnA'
      )
      const firstComment = await service.createCourseQnAComment(
        member.id,
        courseId,
        1,
        'fourth comment of the first QnA'
      )

      expect(secondComment.order).to.equal(1)
      expect(firstComment.order).to.equal(4)
      expect(
        (await findComments(second.id)).map(({ order }) => order)
      ).to.deep.equal([1])
      expect(
        (await findComments(first.id)).map(({ order }) => order)
      ).to.deep.equal([1, 2, 3, 4])
    })

    it('should follow the latest commenter when staff and member comments alternate', async () => {
      const qna = await createQnA(courseId, 1)

      await service.createCourseQnAComment(leader.id, courseId, 1, 'answer')
      expect((await findQnA(qna.id))?.isResolved).to.be.true

      await service.createCourseQnAComment(
        author.id,
        courseId,
        1,
        'more question'
      )
      expect(await findQnA(qna.id)).to.deep.include({
        isResolved: false,
        readBy: [author.id]
      })
      expect(await findComments(qna.id)).to.deep.equal([
        {
          order: 1,
          content: 'answer',
          createdById: leader.id,
          isCourseStaff: true
        },
        {
          order: 2,
          content: 'more question',
          createdById: author.id,
          isCourseStaff: false
        }
      ])
    })

    it('should throw EntityNotExistException when the QnA does not exist', async () => {
      await expect(
        service.createCourseQnAComment(member.id, courseId, nonexistentId, 'x')
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should throw EntityNotExistException when the course does not exist', async () => {
      await expect(
        service.createCourseQnAComment(member.id, nonexistentId, 1, 'x')
      ).to.be.rejectedWith(EntityNotExistException)
    })
  })

  describe('deleteCourseQnAComment', () => {
    const deleteComment = (
      userId: number,
      qnaOrder: number,
      commentOrder: number,
      userRole: Role = Role.User,
      targetCourseId = courseId
    ) =>
      service.deleteCourseQnAComment(
        userId,
        userRole,
        targetCourseId,
        qnaOrder,
        commentOrder
      )

    const createStaffComment = (courseQnAId: number, order: number) =>
      createComment(courseQnAId, order, {
        createdById: leader.id,
        isCourseStaff: true
      })

    it('should let the author delete their own comment', async () => {
      const qna = await createQnA(courseId, 1)
      const comment = await createComment(qna.id, 1)

      const result = await deleteComment(author.id, 1, 1)

      expect(result.id).to.equal(comment.id)
      expect(await findComments(qna.id)).to.deep.equal([])
    })

    it("should let a course leader delete another user's comment", async () => {
      const qna = await createQnA(courseId, 1)
      await createComment(qna.id, 1, { createdById: member.id })

      await deleteComment(leader.id, 1, 1)

      expect(await findComments(qna.id)).to.deep.equal([])
    })

    for (const role of [Role.Admin, Role.SuperAdmin]) {
      it(`should let a site ${role} who is not a course member delete a comment`, async () => {
        const admin = await createUser({ role })
        const qna = await createQnA(courseId, 1)
        await createComment(qna.id, 1)

        await deleteComment(admin.id, 1, 1, role)

        expect(await findComments(qna.id)).to.deep.equal([])
      })
    }

    it('should throw ForbiddenAccessException for another member without changing anything', async () => {
      const qna = await createQnA(courseId, 1, { isResolved: true })
      await createComment(qna.id, 1)
      await createStaffComment(qna.id, 2)
      const before = await findQnA(qna.id)
      const commentsBefore = await findComments(qna.id)

      await expect(deleteComment(member.id, 1, 1)).to.be.rejectedWith(
        ForbiddenAccessException
      )
      expect(await findQnA(qna.id)).to.deep.equal(before)
      expect(await findComments(qna.id)).to.deep.equal(commentsBefore)
    })

    it('should throw ForbiddenAccessException for a non-member user without changing anything', async () => {
      const qna = await createQnA(courseId, 1)
      await createComment(qna.id, 1)
      const commentsBefore = await findComments(qna.id)

      await expect(deleteComment(nonMember.id, 1, 1)).to.be.rejectedWith(
        ForbiddenAccessException
      )
      expect(await findComments(qna.id)).to.deep.equal(commentsBefore)
    })

    it('should unresolve the QnA when the last staff comment is deleted and a member comment remains last', async () => {
      const qna = await createQnA(courseId, 1, { isResolved: true })
      await createComment(qna.id, 1)
      await createStaffComment(qna.id, 2)

      await deleteComment(leader.id, 1, 2)

      expect((await findQnA(qna.id))?.isResolved).to.be.false
    })

    it('should resolve the QnA again when the last member comment is deleted after a staff comment', async () => {
      const qna = await createQnA(courseId, 1, { isResolved: false })
      await createStaffComment(qna.id, 1)
      await createComment(qna.id, 2)

      await deleteComment(author.id, 1, 2)

      expect((await findQnA(qna.id))?.isResolved).to.be.true
      expect(
        (await findComments(qna.id)).map(({ order }) => order)
      ).to.deep.equal([1])
    })

    it('should keep the resolved state of the last comment when a middle comment is deleted', async () => {
      const resolvedQnA = await createQnA(courseId, 1, { isResolved: true })
      await createComment(resolvedQnA.id, 1)
      await createComment(resolvedQnA.id, 2, { createdById: member.id })
      await createStaffComment(resolvedQnA.id, 3)
      const unresolvedQnA = await createQnA(courseId, 2, { isResolved: false })
      await createStaffComment(unresolvedQnA.id, 1)
      await createStaffComment(unresolvedQnA.id, 2)
      await createComment(unresolvedQnA.id, 3)

      await deleteComment(member.id, 1, 2)
      await deleteComment(leader.id, 2, 2)

      expect((await findQnA(resolvedQnA.id))?.isResolved).to.be.true
      expect(
        (await findComments(resolvedQnA.id)).map(({ order }) => order)
      ).to.deep.equal([1, 3])
      expect((await findQnA(unresolvedQnA.id))?.isResolved).to.be.false
      expect(
        (await findComments(unresolvedQnA.id)).map(({ order }) => order)
      ).to.deep.equal([1, 3])
    })

    it('should unresolve the QnA when its only comment is deleted', async () => {
      const qna = await createQnA(courseId, 1, { isResolved: true })
      await createStaffComment(qna.id, 1)

      await deleteComment(leader.id, 1, 1)

      expect((await findQnA(qna.id))?.isResolved).to.be.false
    })

    it('should throw EntityNotExistException when the comment does not exist in the QnA', async () => {
      const qna = await createQnA(courseId, 1)
      const otherQnA = await createQnA(courseId, 2)
      await createComment(otherQnA.id, 1)
      const otherCommentsBefore = await findComments(otherQnA.id)

      await expect(deleteComment(author.id, 1, 1)).to.be.rejectedWith(
        EntityNotExistException
      )
      expect(await findComments(qna.id)).to.deep.equal([])
      expect(await findComments(otherQnA.id)).to.deep.equal(otherCommentsBefore)
    })

    it('should throw EntityNotExistException when the QnA does not exist', async () => {
      await expect(
        deleteComment(author.id, nonexistentId, 1)
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should throw EntityNotExistException when the course does not exist', async () => {
      await expect(
        deleteComment(author.id, 1, 1, Role.User, nonexistentId)
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should not delete a comment of another course QnA with the same order', async () => {
      const other = await createQnA(otherCourseId, 1)
      await createComment(other.id, 1)
      const commentsBefore = await findComments(other.id)

      await expect(deleteComment(author.id, 1, 1)).to.be.rejectedWith(
        EntityNotExistException
      )
      expect(await findComments(other.id)).to.deep.equal(commentsBefore)
    })
  })
})
