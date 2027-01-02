import { CACHE_MANAGER } from '@nestjs/cache-manager'
import { ConfigService } from '@nestjs/config'
import { Test, type TestingModule } from '@nestjs/testing'
import { ContestRole, Language, Level, QnACategory } from '@prisma/client'
import { expect } from 'chai'
import * as dayjs from 'dayjs'
import {
  EntityNotExistException,
  ForbiddenAccessException
} from '@libs/exception'
import {
  PrismaService,
  PrismaTestService,
  type FlatTransactionClient
} from '@libs/prisma'
import { ContestService } from './contest.service'

const nonexistentId = 999999

describe('ContestService - QnA', () => {
  let service: ContestService
  let prisma: PrismaTestService
  let transaction: FlatTransactionClient

  // writer, participant: 대회 참가자 / staff: 대회 Manager
  // outsider: 대회 미등록 일반 사용자 / superAdmin: 대회 미등록 SuperAdmin
  let writerId: number
  let participantId: number
  let staffId: number
  let outsiderId: number
  let superAdminId: number

  let ongoingContestId: number
  let endedContestId: number
  let problemId: number

  before(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ContestService,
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
    service = module.get<ContestService>(ContestService)
    prisma = module.get<PrismaTestService>(PrismaTestService)

    const users = await prisma.user.findMany({
      where: {
        username: { in: ['user01', 'user02', 'user03', 'user04', 'super'] }
      },
      select: { id: true, username: true }
    })
    const idOf = (username: string) =>
      users.find((user) => user.username === username)!.id
    writerId = idOf('user01')
    participantId = idOf('user02')
    staffId = idOf('user03')
    outsiderId = idOf('user04')
    superAdminId = idOf('super')
  })

  const createContest = async (startTime: Date, endTime: Date) => {
    const { id } = await transaction.contest.create({
      data: { title: 'qna contest', startTime, endTime },
      select: { id: true }
    })
    await transaction.userContest.createMany({
      data: [
        { contestId: id, userId: writerId, role: ContestRole.Participant },
        { contestId: id, userId: participantId, role: ContestRole.Participant },
        { contestId: id, userId: staffId, role: ContestRole.Manager }
      ]
    })
    return id
  }

  const createProblem = async () =>
    (
      await transaction.problem.create({
        data: {
          title: 'qna problem',
          description: '',
          inputDescription: '',
          outputDescription: '',
          hint: '',
          languages: [Language.C],
          timeLimit: 1000,
          memoryLimit: 128,
          difficulty: Level.Level1,
          source: '',
          visibleLockTime: new Date()
        },
        select: { id: true }
      })
    ).id

  const createQnA = ({
    contestId,
    order,
    createdById = writerId,
    title = `QnA ${order}`,
    problemId,
    readBy = [createdById]
  }: {
    contestId: number
    order: number
    createdById?: number
    title?: string
    problemId?: number
    readBy?: number[]
  }) =>
    transaction.contestQnA.create({
      data: {
        contestId,
        order,
        createdById,
        title,
        content: 'content',
        category: problemId ? QnACategory.Problem : QnACategory.General,
        problemId,
        readBy
      }
    })

  beforeEach(async () => {
    transaction = await prisma.$begin()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(service as any).prisma = transaction

    ongoingContestId = await createContest(
      dayjs().subtract(1, 'hour').toDate(),
      dayjs().add(1, 'hour').toDate()
    )
    endedContestId = await createContest(
      dayjs().subtract(3, 'hour').toDate(),
      dayjs().subtract(1, 'hour').toDate()
    )
    problemId = await createProblem()
    await transaction.contestProblem.createMany({
      data: [
        { contestId: ongoingContestId, problemId, order: 0 },
        { contestId: endedContestId, problemId, order: 0 }
      ]
    })
  })

  afterEach(async () => {
    await transaction.$rollback()
  })

  after(async () => {
    await prisma.$disconnect()
  })

  const qnaData = { title: 'title', content: 'content' }

  describe('createContestQnA', () => {
    it('should throw EntityNotExistException when contest does not exist', async () => {
      await expect(
        service.createContestQnA(nonexistentId, writerId, qnaData, undefined)
      ).to.be.rejectedWith(EntityNotExistException, 'Contest does not exist')
    })

    it('should create a Problem QnA linked to the problem of the given order with the next QnA order', async () => {
      await createQnA({ contestId: ongoingContestId, order: 1 })

      const created = await service.createContestQnA(
        ongoingContestId,
        writerId,
        qnaData,
        0
      )

      expect(created).to.include({
        contestId: ongoingContestId,
        createdById: writerId,
        category: QnACategory.Problem,
        problemId,
        order: 2
      })
      expect(created.readBy).to.deep.equal([writerId])
    })

    it('should throw EntityNotExistException when no contest problem has the given order', async () => {
      await expect(
        service.createContestQnA(ongoingContestId, writerId, qnaData, 99)
      ).to.be.rejectedWith(
        EntityNotExistException,
        'ContestProblem does not exist'
      )
    })

    it('should allow an unregistered SuperAdmin to create QnA during the contest', async () => {
      const created = await service.createContestQnA(
        ongoingContestId,
        superAdminId,
        qnaData,
        undefined
      )

      expect(created.createdById).to.equal(superAdminId)
    })

    it('should allow an unregistered user to create QnA after the contest ends', async () => {
      const created = await service.createContestQnA(
        endedContestId,
        outsiderId,
        qnaData,
        undefined
      )

      expect(created).to.include({
        contestId: endedContestId,
        createdById: outsiderId,
        category: QnACategory.General
      })
    })
  })

  describe('getContestQnAs', () => {
    const setUpQnAs = async (contestId: number) => {
      await createQnA({ contestId, order: 1, createdById: writerId })
      await createQnA({ contestId, order: 2, createdById: participantId })
    }
    const ordersOf = (qnas: { order: number }[]) =>
      qnas.map(({ order }) => order)

    it('should throw EntityNotExistException when contest does not exist', async () => {
      await expect(
        service.getContestQnAs(writerId, nonexistentId, {})
      ).to.be.rejectedWith(EntityNotExistException)
    })

    it('should forbid anonymous users during the contest', async () => {
      await expect(
        service.getContestQnAs(null, ongoingContestId, {})
      ).to.be.rejectedWith(ForbiddenAccessException)
    })

    it('should return only own QnAs to a participant during the contest', async () => {
      await setUpQnAs(ongoingContestId)

      const qnas = await service.getContestQnAs(writerId, ongoingContestId, {})

      expect(ordersOf(qnas)).to.deep.equal([1])
    })

    it("should not return other participants' QnAs to a participant during the contest even with a category filter", async () => {
      await createQnA({ contestId: ongoingContestId, order: 1 })
      // 필터 조건은 만족하지만 다른 참가자의 글
      await createQnA({
        contestId: ongoingContestId,
        order: 2,
        createdById: participantId
      })
      // 본인 글이지만 필터 조건을 만족하지 않는 글
      await createQnA({ contestId: ongoingContestId, order: 3, problemId })

      const qnas = await service.getContestQnAs(writerId, ongoingContestId, {
        categories: [QnACategory.General]
      })

      expect(
        qnas.map(({ order, createdById, category }) => ({
          order,
          createdById,
          category
        }))
      ).to.deep.equal([
        { order: 1, createdById: writerId, category: QnACategory.General }
      ])
    })

    it('should return all QnAs to contest staff and SuperAdmin during the contest', async () => {
      await setUpQnAs(ongoingContestId)

      const staffQnAs = await service.getContestQnAs(
        staffId,
        ongoingContestId,
        {}
      )
      const superAdminQnAs = await service.getContestQnAs(
        superAdminId,
        ongoingContestId,
        {}
      )

      expect(ordersOf(staffQnAs)).to.deep.equal([2, 1])
      expect(ordersOf(superAdminQnAs)).to.deep.equal([2, 1])
    })

    it('should return all QnAs to anyone after the contest ends', async () => {
      await setUpQnAs(endedContestId)

      const outsiderQnAs = await service.getContestQnAs(
        outsiderId,
        endedContestId,
        {}
      )
      const anonymousQnAs = await service.getContestQnAs(
        null,
        endedContestId,
        {}
      )

      expect(ordersOf(outsiderQnAs)).to.deep.equal([2, 1])
      expect(ordersOf(anonymousQnAs)).to.deep.equal([2, 1])
    })

    it('should mark isRead by whether the user is in readBy, and always true for anonymous users', async () => {
      await createQnA({ contestId: endedContestId, order: 1, readBy: [] })
      await createQnA({
        contestId: endedContestId,
        order: 2,
        readBy: [outsiderId]
      })

      const outsiderQnAs = await service.getContestQnAs(
        outsiderId,
        endedContestId,
        {}
      )
      const anonymousQnAs = await service.getContestQnAs(
        null,
        endedContestId,
        {}
      )

      expect(
        outsiderQnAs.map(({ order, isRead }) => ({ order, isRead }))
      ).to.deep.equal([
        { order: 2, isRead: true },
        { order: 1, isRead: false }
      ])
      expect(
        anonymousQnAs.map(({ order, isRead }) => ({ order, isRead }))
      ).to.deep.equal([
        { order: 2, isRead: true },
        { order: 1, isRead: true }
      ])
      expect(outsiderQnAs[0]).to.not.have.property('readBy')
    })

    describe('filter', () => {
      let otherProblemId: number

      beforeEach(async () => {
        otherProblemId = await createProblem()
        await transaction.contestProblem.create({
          data: {
            contestId: endedContestId,
            problemId: otherProblemId,
            order: 1
          }
        })
        await createQnA({
          contestId: endedContestId,
          order: 1,
          title: 'General question'
        })
        await createQnA({
          contestId: endedContestId,
          order: 2,
          title: 'Question about problem A',
          problemId
        })
        await createQnA({
          contestId: endedContestId,
          order: 3,
          title: 'Question about problem B',
          problemId: otherProblemId
        })
      })

      it('should return only General QnAs when filtering by General category', async () => {
        const qnas = await service.getContestQnAs(writerId, endedContestId, {
          categories: [QnACategory.General]
        })

        expect(ordersOf(qnas)).to.deep.equal([1])
      })

      it('should return all Problem QnAs when problemOrders is not given', async () => {
        const qnas = await service.getContestQnAs(writerId, endedContestId, {
          categories: [QnACategory.Problem]
        })

        expect(ordersOf(qnas)).to.deep.equal([3, 2])
      })

      it('should return only QnAs of the problems at the given orders', async () => {
        const qnas = await service.getContestQnAs(writerId, endedContestId, {
          categories: [QnACategory.Problem],
          problemOrders: [1]
        })

        expect(qnas.map(({ problemId }) => problemId)).to.deep.equal([
          otherProblemId
        ])
      })

      it('should combine category filters with OR', async () => {
        const qnas = await service.getContestQnAs(writerId, endedContestId, {
          categories: [QnACategory.General, QnACategory.Problem],
          problemOrders: [0]
        })

        expect(ordersOf(qnas)).to.deep.equal([2, 1])
      })

      it('should search QnA titles case-insensitively', async () => {
        const qnas = await service.getContestQnAs(writerId, endedContestId, {
          search: 'PROBLEM'
        })

        expect(ordersOf(qnas)).to.deep.equal([3, 2])
      })
    })
  })

  describe('getContestQnA', () => {
    it('should throw EntityNotExistException when contest does not exist', async () => {
      await expect(
        service.getContestQnA(writerId, nonexistentId, 1)
      ).to.be.rejectedWith(EntityNotExistException, 'Contest does not exist')
    })

    it('should throw EntityNotExistException when QnA does not exist', async () => {
      await expect(
        service.getContestQnA(writerId, ongoingContestId, 1)
      ).to.be.rejectedWith(EntityNotExistException, 'ContestQnA does not exist')
    })

    it("should allow contest staff and SuperAdmin to read other users' QnA during the contest", async () => {
      const { id } = await createQnA({ contestId: ongoingContestId, order: 1 })

      const byStaff = await service.getContestQnA(staffId, ongoingContestId, 1)
      const bySuperAdmin = await service.getContestQnA(
        superAdminId,
        ongoingContestId,
        1
      )

      expect(byStaff.id).to.equal(id)
      expect(bySuperAdmin.id).to.equal(id)
    })

    it('should allow other users to read a QnA after the contest ends', async () => {
      const { id } = await createQnA({ contestId: endedContestId, order: 1 })

      const qna = await service.getContestQnA(outsiderId, endedContestId, 1)

      expect(qna.id).to.equal(id)
    })

    it('should add the reader to readBy only once', async () => {
      const { id } = await createQnA({ contestId: ongoingContestId, order: 1 })

      await service.getContestQnA(staffId, ongoingContestId, 1)
      await service.getContestQnA(staffId, ongoingContestId, 1)

      const { readBy } = await transaction.contestQnA.findUniqueOrThrow({
        where: { id }
      })
      expect(readBy).to.deep.equal([writerId, staffId])
    })

    it('should not change readBy when an anonymous user reads a QnA', async () => {
      const { id } = await createQnA({ contestId: endedContestId, order: 1 })

      await service.getContestQnA(null, endedContestId, 1)

      const { readBy } = await transaction.contestQnA.findUniqueOrThrow({
        where: { id }
      })
      expect(readBy).to.deep.equal([writerId])
    })
  })

  describe('deleteContestQnA', () => {
    it('should throw EntityNotExistException when contest does not exist', async () => {
      await expect(
        service.deleteContestQnA(writerId, nonexistentId, 1)
      ).to.be.rejectedWith(EntityNotExistException, 'Contest does not exist')
    })

    it('should throw EntityNotExistException when QnA does not exist', async () => {
      await expect(
        service.deleteContestQnA(writerId, ongoingContestId, 1)
      ).to.be.rejectedWith(EntityNotExistException, 'ContestQnA does not exist')
    })

    it("should allow contest staff and SuperAdmin to delete other users' QnA", async () => {
      await createQnA({ contestId: ongoingContestId, order: 1 })
      await createQnA({ contestId: ongoingContestId, order: 2 })

      await service.deleteContestQnA(staffId, ongoingContestId, 1)
      await service.deleteContestQnA(superAdminId, ongoingContestId, 2)

      expect(
        await transaction.contestQnA.count({
          where: { contestId: ongoingContestId }
        })
      ).to.equal(0)
    })
  })

  describe('createContestQnAComment', () => {
    it('should throw EntityNotExistException when contest does not exist', async () => {
      await expect(
        service.createContestQnAComment(writerId, nonexistentId, 1, 'comment')
      ).to.be.rejectedWith(EntityNotExistException, 'Contest does not exist')
    })

    it('should throw EntityNotExistException when QnA does not exist', async () => {
      await expect(
        service.createContestQnAComment(
          writerId,
          ongoingContestId,
          1,
          'comment'
        )
      ).to.be.rejectedWith(EntityNotExistException, 'ContestQnA does not exist')
    })

    it('should resolve the QnA and leave it unread for others when contest staff comments', async () => {
      const { id } = await createQnA({ contestId: ongoingContestId, order: 1 })

      const comment = await service.createContestQnAComment(
        staffId,
        ongoingContestId,
        1,
        'answer'
      )

      expect(comment).to.include({
        contestQnAId: id,
        createdById: staffId,
        isContestStaff: true,
        order: 1
      })
      const qna = await transaction.contestQnA.findUniqueOrThrow({
        where: { id }
      })
      expect(qna.isResolved).to.be.true
      expect(qna.readBy).to.deep.equal([staffId])
    })

    it('should treat an unregistered SuperAdmin as contest staff', async () => {
      const { id } = await createQnA({ contestId: ongoingContestId, order: 1 })

      const comment = await service.createContestQnAComment(
        superAdminId,
        ongoingContestId,
        1,
        'answer'
      )

      expect(comment.isContestStaff).to.be.true
      const qna = await transaction.contestQnA.findUniqueOrThrow({
        where: { id }
      })
      expect(qna.isResolved).to.be.true
    })

    it('should unresolve the QnA when the writer comments after a staff answer', async () => {
      const { id } = await createQnA({ contestId: ongoingContestId, order: 1 })
      await service.createContestQnAComment(staffId, ongoingContestId, 1, 'a')

      const comment = await service.createContestQnAComment(
        writerId,
        ongoingContestId,
        1,
        'follow-up'
      )

      expect(comment).to.include({ isContestStaff: false, order: 2 })
      const qna = await transaction.contestQnA.findUniqueOrThrow({
        where: { id }
      })
      expect(qna.isResolved).to.be.false
    })

    it('should allow any user to comment after the contest ends', async () => {
      await createQnA({ contestId: endedContestId, order: 1 })

      const comment = await service.createContestQnAComment(
        outsiderId,
        endedContestId,
        1,
        'comment'
      )

      expect(comment).to.include({
        createdById: outsiderId,
        isContestStaff: false
      })
    })
  })

  describe('deleteContestQnAComment', () => {
    let qnaId: number

    beforeEach(async () => {
      ;({ id: qnaId } = await createQnA({
        contestId: ongoingContestId,
        order: 1
      }))
    })

    const createComment = (
      order: number,
      createdById: number,
      isContestStaff: boolean
    ) =>
      transaction.contestQnAComment.create({
        data: {
          contestQnAId: qnaId,
          order,
          createdById,
          isContestStaff,
          content: 'comment'
        }
      })
    const isResolved = async () =>
      (await transaction.contestQnA.findUniqueOrThrow({ where: { id: qnaId } }))
        .isResolved

    it('should throw EntityNotExistException when contest does not exist', async () => {
      await expect(
        service.deleteContestQnAComment(writerId, nonexistentId, 1, 1)
      ).to.be.rejectedWith(EntityNotExistException, 'Contest does not exist')
    })

    it('should throw EntityNotExistException when QnA does not exist', async () => {
      await expect(
        service.deleteContestQnAComment(writerId, ongoingContestId, 99, 1)
      ).to.be.rejectedWith(EntityNotExistException, 'ContestQnA does not exist')
    })

    it('should throw EntityNotExistException when comment does not exist', async () => {
      await expect(
        service.deleteContestQnAComment(writerId, ongoingContestId, 1, 99)
      ).to.be.rejectedWith(
        EntityNotExistException,
        'ContestQnAComment does not exist'
      )
    })

    it("should allow contest staff to delete other users' comments", async () => {
      const { id } = await createComment(1, writerId, false)

      const deleted = await service.deleteContestQnAComment(
        staffId,
        ongoingContestId,
        1,
        1
      )

      expect(deleted.id).to.equal(id)
      expect(await transaction.contestQnAComment.findUnique({ where: { id } }))
        .to.be.null
    })

    it('should recalculate isResolved from the remaining last comment', async () => {
      await createComment(1, staffId, true)
      await createComment(2, writerId, false)

      // 마지막 댓글(작성자)을 지우면 남은 마지막 댓글이 운영진 댓글이므로 resolved
      await service.deleteContestQnAComment(writerId, ongoingContestId, 1, 2)
      expect(await isResolved()).to.be.true

      // 남은 댓글이 없으면 unresolved
      await service.deleteContestQnAComment(staffId, ongoingContestId, 1, 1)
      expect(await isResolved()).to.be.false
    })
  })
})
