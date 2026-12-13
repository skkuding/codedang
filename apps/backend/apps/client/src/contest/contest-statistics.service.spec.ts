import { CACHE_MANAGER } from '@nestjs/cache-manager'
import { ConfigService } from '@nestjs/config'
import { Test, type TestingModule } from '@nestjs/testing'
import { Language, Level, ResultStatus } from '@prisma/client'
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

describe('ContestService - Statistics', () => {
  let service: ContestService
  let prisma: PrismaTestService
  let transaction: FlatTransactionClient
  let user01Id: number
  let user02Id: number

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
      where: { username: { in: ['user01', 'user02'] } },
      select: { id: true, username: true }
    })
    user01Id = users.find(({ username }) => username === 'user01')!.id
    user02Id = users.find(({ username }) => username === 'user02')!.id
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

  const createContest = async (startTime: Date, endTime: Date) =>
    (
      await transaction.contest.create({
        data: { title: 'statistics contest', startTime, endTime },
        select: { id: true }
      })
    ).id

  const createProblem = async (title: string, languages: Language[]) =>
    (
      await transaction.problem.create({
        data: {
          title,
          description: '',
          inputDescription: '',
          outputDescription: '',
          hint: '',
          languages,
          timeLimit: 1000,
          memoryLimit: 128,
          difficulty: Level.Level1,
          source: '',
          visibleLockTime: new Date()
        },
        select: { id: true }
      })
    ).id

  describe('getContestProblemStatistics', () => {
    // 6시간 대회 → 1시간 간격의 타임슬롯 6개
    let startTime: dayjs.Dayjs
    let endTime: dayjs.Dayjs
    let contestId: number
    let problemId: number

    beforeEach(async () => {
      startTime = dayjs().subtract(7, 'hour').startOf('minute')
      endTime = startTime.add(6, 'hour')
      contestId = await createContest(startTime.toDate(), endTime.toDate())
      problemId = await createProblem('Problem A', [Language.C, Language.Cpp])
      await transaction.contestProblem.create({
        data: { contestId, problemId, order: 0 }
      })
    })

    const submission = (
      result: ResultStatus,
      createTime: dayjs.Dayjs,
      overrides: {
        userId?: number | null
        language?: Language
        contestId?: number
        problemId?: number
      } = {}
    ) => ({
      contestId,
      problemId,
      userId: user01Id,
      code: [],
      language: Language.C,
      result,
      createTime: createTime.toDate(),
      ...overrides
    })

    const getStatistics = () =>
      service.getContestProblemStatistics({ contestId, problemId })

    it('should throw EntityNotExistException when contest does not exist', async () => {
      await expect(
        service.getContestProblemStatistics({
          contestId: nonexistentId,
          problemId
        })
      ).to.be.rejectedWith(EntityNotExistException, 'Contest does not exist')
    })

    it('should throw EntityNotExistException when the problem is not in the contest', async () => {
      const otherProblemId = await createProblem('Other', [Language.C])

      await expect(
        service.getContestProblemStatistics({
          contestId,
          problemId: otherProblemId
        })
      ).to.be.rejectedWith(EntityNotExistException, 'Problem does not exist')
    })

    it('should throw ForbiddenAccessException before the contest ends', async () => {
      const ongoingContestId = await createContest(
        dayjs().subtract(1, 'hour').toDate(),
        dayjs().add(1, 'hour').toDate()
      )
      await transaction.contestProblem.create({
        data: { contestId: ongoingContestId, problemId, order: 0 }
      })

      await expect(
        service.getContestProblemStatistics({
          contestId: ongoingContestId,
          problemId
        })
      ).to.be.rejectedWith(ForbiddenAccessException)
    })

    it('should count submissions by result type in the distribution', async () => {
      const inPeriod = startTime.add(30, 'minute')
      await transaction.submission.createMany({
        data: [
          submission(ResultStatus.Accepted, inPeriod),
          submission(ResultStatus.WrongAnswer, inPeriod),
          submission(ResultStatus.WrongAnswer, inPeriod, { userId: user02Id }),
          submission(ResultStatus.TimeLimitExceeded, inPeriod),
          submission(ResultStatus.MemoryLimitExceeded, inPeriod),
          submission(ResultStatus.RuntimeError, inPeriod),
          submission(ResultStatus.SegmentationFaultError, inPeriod),
          submission(ResultStatus.CompileError, inPeriod),
          submission(ResultStatus.OutputLimitExceeded, inPeriod)
        ]
      })

      const {
        contestId: id,
        problemId: pid,
        distribution
      } = await getStatistics()

      expect(id).to.equal(contestId)
      expect(pid).to.equal(problemId)
      expect(distribution).to.deep.equal({
        totalSubmissions: 9,
        counts: { WA: 2, TLE: 1, MLE: 1, RE: 2, CE: 1, ETC: 1 }
      })
    })

    it('should exclude submissions out of the contest period, in disallowed languages, without user, or for other contests and problems', async () => {
      const otherContestId = await createContest(
        startTime.toDate(),
        endTime.toDate()
      )
      const otherProblemId = await createProblem('Other', [Language.C])
      await transaction.contestProblem.create({
        data: { contestId, problemId: otherProblemId, order: 1 }
      })
      const inPeriod = startTime.add(30, 'minute')

      await transaction.submission.createMany({
        data: [
          submission(ResultStatus.WrongAnswer, inPeriod),
          submission(ResultStatus.WrongAnswer, startTime.subtract(1, 'minute')),
          submission(ResultStatus.WrongAnswer, endTime.add(1, 'minute')),
          submission(ResultStatus.WrongAnswer, inPeriod, {
            language: Language.Python3
          }),
          submission(ResultStatus.WrongAnswer, inPeriod, { userId: null }),
          submission(ResultStatus.WrongAnswer, inPeriod, {
            contestId: otherContestId
          }),
          submission(ResultStatus.WrongAnswer, inPeriod, {
            problemId: otherProblemId
          })
        ]
      })

      const { distribution, timeline } = await getStatistics()

      expect(distribution.totalSubmissions).to.equal(1)
      expect(distribution.counts.WA).to.equal(1)
      expect(
        timeline.series.reduce((sum, slot) => sum + slot.wrong, 0)
      ).to.equal(1)
    })

    it('should split the contest period into 6 slots and count accepted and wrong submissions in each slot', async () => {
      await transaction.submission.createMany({
        data: [
          // 시작 시각은 첫 슬롯
          submission(ResultStatus.Accepted, startTime),
          submission(ResultStatus.WrongAnswer, startTime.add(70, 'minute')),
          submission(ResultStatus.CompileError, startTime.add(150, 'minute')),
          submission(ResultStatus.Accepted, startTime.add(150, 'minute')),
          // 종료 시각은 마지막 슬롯
          submission(ResultStatus.TimeLimitExceeded, endTime)
        ]
      })

      const { timeline } = await getStatistics()

      expect(timeline.intervalMinutes).to.equal(60)
      expect(timeline.series).to.deep.equal(
        [
          { accepted: 1, wrong: 0 },
          { accepted: 0, wrong: 1 },
          { accepted: 1, wrong: 1 },
          { accepted: 0, wrong: 0 },
          { accepted: 0, wrong: 0 },
          { accepted: 0, wrong: 1 }
        ].map((counts, index) => ({
          timestamp: startTime.add(index, 'hour').toISOString(),
          ...counts
        }))
      )
    })

    it('should return empty statistics when there is no submission', async () => {
      const { distribution, timeline } = await getStatistics()

      expect(distribution).to.deep.equal({
        totalSubmissions: 0,
        counts: { WA: 0, TLE: 0, MLE: 0, RE: 0, CE: 0, ETC: 0 }
      })
      expect(timeline).to.deep.equal({
        intervalMinutes: 0,
        series: Array.from({ length: 6 }, () => ({
          timestamp: null,
          accepted: 0,
          wrong: 0
        }))
      })
    })
  })

  describe('getAllSubmissionsByContest', () => {
    it('should return submissions with username, problem title and problem order', async () => {
      const contestId = await createContest(
        dayjs().subtract(3, 'hour').toDate(),
        dayjs().subtract(1, 'hour').toDate()
      )
      const problemAId = await createProblem('Problem A', [Language.C])
      const problemBId = await createProblem('Problem B', [Language.C])
      await transaction.contestProblem.createMany({
        data: [
          { contestId, problemId: problemAId, order: 1 },
          { contestId, problemId: problemBId, order: 0 }
        ]
      })
      const createTime = dayjs().subtract(2, 'hour').toDate()
      await transaction.submission.createMany({
        data: [
          {
            contestId,
            problemId: problemAId,
            userId: user01Id,
            code: [],
            codeSize: 100,
            language: Language.C,
            result: ResultStatus.Accepted,
            createTime
          },
          {
            contestId,
            problemId: problemBId,
            userId: user02Id,
            code: [],
            codeSize: 200,
            language: Language.C,
            result: ResultStatus.WrongAnswer,
            createTime
          }
        ]
      })

      const submissions = await service.getAllSubmissionsByContest(contestId)

      const ids = await transaction.submission.findMany({
        where: { contestId },
        select: { id: true, problemId: true }
      })
      const idOf = (pid: number) => ids.find((s) => s.problemId === pid)!.id
      expect(submissions).to.have.deep.members([
        {
          id: idOf(problemAId),
          problemId: problemAId,
          userId: user01Id,
          username: 'user01',
          title: 'Problem A',
          order: 1,
          result: ResultStatus.Accepted,
          language: Language.C,
          codeSize: 100,
          createTime
        },
        {
          id: idOf(problemBId),
          problemId: problemBId,
          userId: user02Id,
          username: 'user02',
          title: 'Problem B',
          order: 0,
          result: ResultStatus.WrongAnswer,
          language: Language.C,
          codeSize: 200,
          createTime
        }
      ])
    })

    it('should throw ForbiddenAccessException before the contest ends', async () => {
      const contestId = await createContest(
        dayjs().subtract(1, 'hour').toDate(),
        dayjs().add(1, 'hour').toDate()
      )

      await expect(
        service.getAllSubmissionsByContest(contestId)
      ).to.be.rejectedWith(ForbiddenAccessException)
    })
  })
})
