import { CACHE_MANAGER } from '@nestjs/cache-manager'
import { ConfigService } from '@nestjs/config'
import { Test, type TestingModule } from '@nestjs/testing'
import { ContestRole, Language, Level, ResultStatus } from '@prisma/client'
import { expect } from 'chai'
import * as dayjs from 'dayjs'
import {
  PrismaService,
  PrismaTestService,
  type FlatTransactionClient
} from '@libs/prisma'
import { ContestService } from './contest.service'

type ProblemRecordInput = {
  contestProblemId: number
  score?: number
  finalScore?: number
  submitCountPenalty?: number
  timePenalty?: number
  finalSubmitCountPenalty?: number
  finalTimePenalty?: number
  finishTime?: Date
  isFirstSolver?: boolean
}

describe('ContestService - Leaderboard', () => {
  let service: ContestService
  let prisma: PrismaTestService
  let transaction: FlatTransactionClient
  const userIds: Record<string, number> = {}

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
        username: { in: ['user01', 'user02', 'user03', 'user04', 'user05'] }
      },
      select: { id: true, username: true }
    })
    users.forEach(({ id, username }) => (userIds[username] = id))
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

  const createContest = async ({
    freezeTime = null,
    unfreeze = false
  }: { freezeTime?: Date | null; unfreeze?: boolean } = {}) =>
    (
      await transaction.contest.create({
        data: {
          title: 'leaderboard contest',
          startTime: dayjs().subtract(2, 'hour').toDate(),
          endTime: dayjs().add(1, 'hour').toDate(),
          freezeTime,
          unfreeze
        },
        select: { id: true }
      })
    ).id

  const createProblem = async (title: string) =>
    (
      await transaction.problem.create({
        data: {
          title,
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

  /** order 0부터 순서대로 문제를 대회에 추가합니다 */
  const addProblems = async (contestId: number, scores: number[]) => {
    const problems: { id: number; problemId: number }[] = []
    for (const [order, score] of scores.entries()) {
      const problemId = await createProblem(`Problem ${order}`)
      const { id } = await transaction.contestProblem.create({
        data: { contestId, problemId, order, score },
        select: { id: true }
      })
      problems.push({ id, problemId })
    }
    return problems
  }

  const registerUser = (
    contestId: number,
    username: string,
    role: ContestRole = ContestRole.Participant
  ) =>
    transaction.userContest.create({
      data: { contestId, userId: userIds[username], role }
    })

  /** 참가 등록(UserContest)과 문제별 기록이 포함된 ContestRecord를 생성합니다 */
  const createParticipant = async (
    contestId: number,
    username: string,
    problemRecords: ProblemRecordInput[] = []
  ) => {
    await registerUser(contestId, username)
    await transaction.contestRecord.create({
      data: {
        contestId,
        userId: userIds[username],
        contestProblemRecord: { create: problemRecords }
      }
    })
  }

  const createSubmissions = (
    contestId: number,
    username: string,
    problemId: number,
    createTimes: Date[]
  ) =>
    transaction.submission.createMany({
      data: createTimes.map((createTime) => ({
        contestId,
        problemId,
        userId: userIds[username],
        code: [],
        language: Language.C,
        result: ResultStatus.WrongAnswer,
        createTime
      }))
    })

  /** 비교를 위해 순위 관련 필드만 추출합니다 */
  const summarize = (
    leaderboard: Awaited<
      ReturnType<ContestService['getContestLeaderboard']>
    >['leaderboard']
  ) =>
    leaderboard.map(
      ({ username, rank, solvedProblemCount, totalScore, totalPenalty }) => ({
        username,
        rank,
        solvedProblemCount,
        totalScore,
        totalPenalty
      })
    )

  describe('ranking', () => {
    it('should rank by solved problem count desc, then total penalty asc', async () => {
      const contestId = await createContest()
      const [p0, p1] = await addProblems(contestId, [100, 200])
      const finishTime = dayjs().subtract(1, 'hour').toDate()

      // user01: 1문제, 패널티 5
      await createParticipant(contestId, 'user01', [
        {
          contestProblemId: p0.id,
          finalScore: 100,
          finalTimePenalty: 5,
          finishTime
        }
      ])
      // user02: 2문제, 패널티 40
      await createParticipant(contestId, 'user02', [
        {
          contestProblemId: p0.id,
          finalScore: 100,
          finalTimePenalty: 10,
          finalSubmitCountPenalty: 20,
          finishTime
        },
        {
          contestProblemId: p1.id,
          finalScore: 200,
          finalTimePenalty: 10,
          finishTime
        }
      ])
      // user03: 2문제, 패널티 30
      await createParticipant(contestId, 'user03', [
        {
          contestProblemId: p0.id,
          finalScore: 100,
          finalTimePenalty: 10,
          finishTime
        },
        {
          contestProblemId: p1.id,
          finalScore: 200,
          finalTimePenalty: 20,
          finishTime
        }
      ])

      const { leaderboard } = await service.getContestLeaderboard(contestId)

      expect(summarize(leaderboard)).to.deep.equal([
        {
          username: 'user03',
          rank: 1,
          solvedProblemCount: 2,
          totalScore: 300,
          totalPenalty: 30
        },
        {
          username: 'user02',
          rank: 2,
          solvedProblemCount: 2,
          totalScore: 300,
          totalPenalty: 40
        },
        {
          username: 'user01',
          rank: 3,
          solvedProblemCount: 1,
          totalScore: 100,
          totalPenalty: 5
        }
      ])
    })

    it('should not add score or penalty of unsolved problems to totals', async () => {
      const contestId = await createContest()
      const [p0, p1] = await addProblems(contestId, [100, 100])

      await createParticipant(contestId, 'user01', [
        {
          contestProblemId: p0.id,
          finalScore: 100,
          finalTimePenalty: 10,
          finishTime: dayjs().subtract(1, 'hour').toDate()
        },
        // 오답 제출 패널티만 있고 맞히지 못한 문제
        { contestProblemId: p1.id, finalScore: 0, finalSubmitCountPenalty: 40 }
      ])

      const { leaderboard } = await service.getContestLeaderboard(contestId)

      expect(leaderboard[0]).to.include({
        solvedProblemCount: 1,
        totalScore: 100,
        totalPenalty: 10
      })
    })

    it('should rank earlier last accepted time higher when solved count and penalty are tied', async () => {
      const contestId = await createContest()
      const [p0] = await addProblems(contestId, [100])

      await createParticipant(contestId, 'user01', [
        {
          contestProblemId: p0.id,
          finalScore: 100,
          finalTimePenalty: 10,
          finishTime: dayjs().subtract(30, 'minute').toDate()
        }
      ])
      await createParticipant(contestId, 'user02', [
        {
          contestProblemId: p0.id,
          finalScore: 100,
          finalTimePenalty: 10,
          finishTime: dayjs().subtract(60, 'minute').toDate()
        }
      ])

      const { leaderboard } = await service.getContestLeaderboard(contestId)

      expect(
        leaderboard.map(({ username, rank }) => ({ username, rank }))
      ).to.deep.equal([
        { username: 'user02', rank: 1 },
        { username: 'user01', rank: 2 }
      ])
    })

    it('should give the same rank to fully tied participants and skip the following rank', async () => {
      const contestId = await createContest()
      const [p0] = await addProblems(contestId, [100])
      const finishTime = dayjs().subtract(1, 'hour').toDate()
      const solved = [
        {
          contestProblemId: p0.id,
          finalScore: 100,
          finalTimePenalty: 10,
          finishTime
        }
      ]

      await createParticipant(contestId, 'user01', solved)
      await createParticipant(contestId, 'user02', solved)
      await createParticipant(contestId, 'user03')

      const { leaderboard } = await service.getContestLeaderboard(contestId)

      expect(leaderboard.map(({ rank }) => rank)).to.deep.equal([1, 1, 3])
      expect(leaderboard[2]).to.include({
        username: 'user03',
        solvedProblemCount: 0,
        lastAcceptedTime: null
      })
    })
  })

  describe('problem records', () => {
    it('should return default values for problems without a problem record', async () => {
      const contestId = await createContest()
      const [p0, p1] = await addProblems(contestId, [100, 100])
      await createParticipant(contestId, 'user01', [
        {
          contestProblemId: p0.id,
          finalScore: 100,
          finishTime: dayjs().subtract(1, 'hour').toDate()
        }
      ])
      // 기록은 없지만 제출 이력은 있는 문제
      await createSubmissions(contestId, 'user01', p1.problemId, [
        dayjs().subtract(1, 'hour').toDate(),
        dayjs().subtract(50, 'minute').toDate()
      ])

      const { leaderboard } = await service.getContestLeaderboard(contestId)

      expect(leaderboard[0].problemRecords).to.have.lengthOf(2)
      expect(leaderboard[0].problemRecords[1]).to.deep.equal({
        order: 1,
        problemId: p1.problemId,
        penalty: 0,
        submissionCount: 2,
        score: 0,
        isFrozen: false,
        isFirstSolver: false
      })
    })

    it('should return problem records ordered by contest problem order', async () => {
      const contestId = await createContest()
      const problems = await addProblems(contestId, [100, 100, 100])
      await createParticipant(contestId, 'user01', [
        {
          contestProblemId: problems[2].id,
          finalScore: 100,
          isFirstSolver: true,
          finishTime: dayjs().subtract(1, 'hour').toDate()
        }
      ])

      const { leaderboard } = await service.getContestLeaderboard(contestId)

      const { problemRecords } = leaderboard[0]
      expect(problemRecords.map(({ order }) => order)).to.deep.equal([0, 1, 2])
      expect(problemRecords[2]).to.include({ score: 100, isFirstSolver: true })
    })
  })

  describe('participants', () => {
    it('should exclude contest records of users who are not registered in the contest', async () => {
      const contestId = await createContest()
      await addProblems(contestId, [100])
      await createParticipant(contestId, 'user01')
      // UserContest 없이 ContestRecord만 남아 있는 사용자
      await transaction.contestRecord.create({
        data: { contestId, userId: userIds.user02 }
      })

      const { leaderboard } = await service.getContestLeaderboard(contestId)

      expect(leaderboard.map(({ username }) => username)).to.deep.equal([
        'user01'
      ])
    })
  })

  describe('search', () => {
    it('should filter by username case-insensitively while keeping the original rank', async () => {
      const contestId = await createContest()
      const [p0] = await addProblems(contestId, [100])
      await createParticipant(contestId, 'user01', [
        {
          contestProblemId: p0.id,
          finalScore: 100,
          finishTime: dayjs().subtract(1, 'hour').toDate()
        }
      ])
      await createParticipant(contestId, 'user02')

      const { leaderboard } = await service.getContestLeaderboard(
        contestId,
        undefined,
        'USER02'
      )

      expect(
        leaderboard.map(({ username, rank }) => ({ username, rank }))
      ).to.deep.equal([{ username: 'user02', rank: 2 }])
    })
  })

  describe('contestRole and maxScore', () => {
    it('should return the sum of contest problem scores as maxScore', async () => {
      const contestId = await createContest()
      await addProblems(contestId, [100, 250, 0])

      const { maxScore } = await service.getContestLeaderboard(contestId)

      expect(maxScore).to.equal(350)
    })

    it('should return 0 as maxScore when the contest has no problems', async () => {
      const contestId = await createContest()

      const { maxScore } = await service.getContestLeaderboard(contestId)

      expect(maxScore).to.equal(0)
    })

    it("should return the requesting user's contest role", async () => {
      const contestId = await createContest()
      await registerUser(contestId, 'user05', ContestRole.Manager)

      const { contestRole } = await service.getContestLeaderboard(
        contestId,
        userIds.user05
      )

      expect(contestRole).to.equal(ContestRole.Manager)
    })

    it('should return null as contestRole when the user is not logged in or not in the contest', async () => {
      const contestId = await createContest()
      await registerUser(contestId, 'user05', ContestRole.Manager)

      const anonymous = await service.getContestLeaderboard(contestId)
      const outsider = await service.getContestLeaderboard(
        contestId,
        userIds.user04
      )

      expect(anonymous.contestRole).to.be.null
      expect(outsider.contestRole).to.be.null
    })
  })

  describe('freeze', () => {
    const beforeFreeze = () => dayjs().subtract(1, 'hour').toDate()
    const afterFreeze = () => dayjs().subtract(10, 'minute').toDate()

    /**
     * freeze 이전: p0 정답, p1 오답 1회
     * freeze 이후: p1 오답 1회 후 정답
     */
    const setUpFrozenScenario = async (contestId: number) => {
      const [p0, p1] = await addProblems(contestId, [100, 200])
      await createParticipant(contestId, 'user01', [
        {
          contestProblemId: p0.id,
          score: 100,
          finalScore: 100,
          timePenalty: 60,
          finalTimePenalty: 60,
          finishTime: beforeFreeze()
        },
        {
          contestProblemId: p1.id,
          score: 0,
          finalScore: 200,
          submitCountPenalty: 20,
          finalSubmitCountPenalty: 40,
          finalTimePenalty: 110,
          finishTime: afterFreeze()
        }
      ])
      await createSubmissions(contestId, 'user01', p0.problemId, [
        beforeFreeze()
      ])
      await createSubmissions(contestId, 'user01', p1.problemId, [
        beforeFreeze(),
        afterFreeze(),
        afterFreeze()
      ])
    }

    it('should show records and submission counts before the freeze time while frozen', async () => {
      const contestId = await createContest({
        freezeTime: dayjs().subtract(30, 'minute').toDate()
      })
      await setUpFrozenScenario(contestId)

      const { leaderboard } = await service.getContestLeaderboard(contestId)

      expect(leaderboard[0]).to.include({
        solvedProblemCount: 1,
        totalScore: 100,
        totalPenalty: 60
      })
      expect(
        leaderboard[0].problemRecords.map(
          ({ score, penalty, submissionCount, isFrozen }) => ({
            score,
            penalty,
            submissionCount,
            isFrozen
          })
        )
      ).to.deep.equal([
        { score: 100, penalty: 60, submissionCount: 1, isFrozen: false },
        { score: 0, penalty: 20, submissionCount: 1, isFrozen: true }
      ])
    })

    it('should mark a problem as frozen when only its submission count changed after the freeze time', async () => {
      const contestId = await createContest({
        freezeTime: dayjs().subtract(30, 'minute').toDate()
      })
      const [p0] = await addProblems(contestId, [100])
      await createParticipant(contestId, 'user01', [
        { contestProblemId: p0.id }
      ])
      await createSubmissions(contestId, 'user01', p0.problemId, [
        beforeFreeze(),
        afterFreeze()
      ])

      const { leaderboard } = await service.getContestLeaderboard(contestId)

      expect(leaderboard[0].problemRecords[0]).to.include({
        score: 0,
        submissionCount: 1,
        isFrozen: true
      })
    })

    it('should show final records after the leaderboard is unfrozen', async () => {
      const contestId = await createContest({
        freezeTime: dayjs().subtract(30, 'minute').toDate(),
        unfreeze: true
      })
      await setUpFrozenScenario(contestId)

      const { leaderboard } = await service.getContestLeaderboard(contestId)

      expect(leaderboard[0]).to.include({
        solvedProblemCount: 2,
        totalScore: 300,
        totalPenalty: 210
      })
      expect(
        leaderboard[0].problemRecords.map(
          ({ score, submissionCount, isFrozen }) => ({
            score,
            submissionCount,
            isFrozen
          })
        )
      ).to.deep.equal([
        { score: 100, submissionCount: 1, isFrozen: false },
        { score: 200, submissionCount: 3, isFrozen: false }
      ])
    })

    it('should show final records before the freeze time is reached', async () => {
      const contestId = await createContest({
        freezeTime: dayjs().add(30, 'minute').toDate()
      })
      const [p0] = await addProblems(contestId, [100])
      await createParticipant(contestId, 'user01', [
        {
          contestProblemId: p0.id,
          score: 100,
          finalScore: 100,
          finishTime: beforeFreeze()
        }
      ])
      await createSubmissions(contestId, 'user01', p0.problemId, [
        beforeFreeze(),
        afterFreeze()
      ])

      const { leaderboard } = await service.getContestLeaderboard(contestId)

      expect(leaderboard[0].problemRecords[0]).to.include({
        score: 100,
        submissionCount: 2,
        isFrozen: false
      })
    })
  })
})
