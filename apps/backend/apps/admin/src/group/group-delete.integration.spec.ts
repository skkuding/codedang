import { PrismaClient, Role, type Prisma } from '@prisma/client'
import type { Cache } from 'cache-manager'
import { expect } from 'chai'
import { randomUUID } from 'crypto'
import { AuthenticatedUser } from '@libs/auth'
import { MAX_DATE } from '@libs/constants'
import { ConflictFoundException } from '@libs/exception'
import type { PrismaService } from '@libs/prisma'
import { GroupType } from '@admin/@generated'
import { GroupService } from './group.service'

const integration = process.env.BLUEPRINT_TEST_DATABASE_URL
  ? describe
  : describe.skip
integration('Blueprint Section deletion database transactions', () => {
  // This body runs even under describe.skip, and PrismaClient throws on an undefined url.
  const url = process.env.BLUEPRINT_TEST_DATABASE_URL
  const db = new PrismaClient(
    url ? { datasources: { db: { url } } } : undefined
  )
  const service = new GroupService(db as PrismaService, {} as Cache)

  let user: AuthenticatedUser
  let problemId: number

  const createAssignment = async (
    tx: Prisma.TransactionClient,
    groupId: number
  ) => {
    const assignment = await tx.assignment.create({
      data: {
        groupId,
        title: 'A',
        description: 'D',
        startTime: new Date('2027-01-01'),
        endTime: new Date('2027-01-03')
      }
    })
    await tx.assignmentProblem.create({
      data: { assignmentId: assignment.id, problemId, order: 0, score: 10 }
    })
    return assignment
  }

  const createSection = async (blueprintCourseId: number | null) => {
    const group = await db.group.create({
      data: {
        groupName: user.username,
        config: {},
        courseInfo: {
          create: {
            courseNum: 'CS',
            classNum: 1,
            semester: '2026',
            professor: 'P',
            blueprintCourseId
          }
        },
        userGroup: { create: { userId: user.id, isGroupLeader: true } }
      }
    })
    const assignment = await createAssignment(db, group.id)
    // Default records created on enrollment and assignment creation
    await db.assignmentRecord.create({
      data: { assignmentId: assignment.id, userId: user.id }
    })
    await db.assignmentProblemRecord.create({
      data: { assignmentId: assignment.id, userId: user.id, problemId }
    })
    return { groupId: group.id, assignmentId: assignment.id }
  }

  const createBlueprintSection = async () => {
    const course = await db.blueprintCourse.create({
      data: {
        courseTitle: user.username,
        courseNum: 'CS',
        semester: '2026',
        professor: 'P',
        createdById: user.id
      }
    })
    return createSection(course.id)
  }

  const submissionData = (assignmentId: number) => ({
    assignmentId,
    problemId,
    userId: user.id,
    code: [],
    language: 'Python3' as const,
    result: 'Accepted' as const
  })

  const deleteSection = (groupId: number) =>
    service.deleteGroup(groupId, GroupType.Course, user)

  const groupExists = async (groupId: number) =>
    (await db.group.count({ where: { id: groupId } })) === 1

  /** Waits until deleteGroup is blocked by a row lock of another transaction. */
  const waitForLockWait = async () => {
    for (let i = 0; i < 100; i++) {
      const [{ count }] = await db.$queryRaw<{ count: bigint }[]>`
        SELECT count(*) FROM pg_locks WHERE NOT granted`
      if (count > 0n) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error('deleteGroup did not wait for a row lock')
  }

  /** Starts deleteGroup while write is uncommitted, then commits once deleteGroup is blocked. */
  const deleteWhileWriting = async (
    groupId: number,
    write: (tx: Prisma.TransactionClient) => Promise<unknown>
  ) => {
    let signal!: () => void
    let release!: () => void
    const written = new Promise<void>((resolve) => (signal = resolve))
    const released = new Promise<void>((resolve) => (release = resolve))
    const writer = db.$transaction(
      async (tx) => {
        await write(tx)
        signal()
        await released
      },
      { timeout: 10000 }
    )
    await written
    const deletion = deleteSection(groupId)
    deletion.catch(() => undefined)
    try {
      await waitForLockWait()
    } finally {
      release()
      await writer
    }
    return { deletion }
  }

  beforeEach(async () => {
    const tag = randomUUID()
    const owner = await db.user.create({
      data: {
        username: tag,
        nickname: tag,
        email: `${tag}@test.invalid`,
        password: '',
        role: Role.User
      }
    })
    user = new AuthenticatedUser(owner.id, owner.username, owner.role)
    const problem = await db.problem.create({
      data: {
        title: tag,
        description: 'D',
        inputDescription: '',
        outputDescription: '',
        hint: '',
        languages: ['Python3'],
        timeLimit: 1000,
        memoryLimit: 128,
        difficulty: 'Level1',
        source: '',
        visibleLockTime: MAX_DATE,
        createdById: owner.id,
        solution: [{ language: 'Python3', code: 'pass' }]
      }
    })
    problemId = problem.id
  })

  after(async () => {
    await db.$disconnect()
  })

  it('deletes a Blueprint Section that only has default records', async () => {
    const { groupId, assignmentId } = await createBlueprintSection()

    await deleteSection(groupId)

    expect(await groupExists(groupId)).to.equal(false)
    expect(await db.assignment.count({ where: { id: assignmentId } })).to.equal(
      0
    )
  })

  it('blocks deletion when a record has an auto-finalized score of 0', async () => {
    const { groupId, assignmentId } = await createBlueprintSection()
    // Same query as autoFinalizeScore, which also finalizes unsubmitted records as 0.
    await db.$executeRaw`
      UPDATE "assignment_problem_record" SET "final_score" = "score"
      WHERE "assignmentId" = ${assignmentId}`

    await expect(deleteSection(groupId)).to.be.rejectedWith(
      ConflictFoundException,
      'Learning records exist'
    )
    expect(await groupExists(groupId)).to.equal(true)
  })

  it('waits for an in-progress grade update and then blocks deletion', async () => {
    const { groupId, assignmentId } = await createBlueprintSection()

    const { deletion } = await deleteWhileWriting(groupId, (tx) =>
      tx.assignmentProblemRecord.updateMany({
        where: { assignmentId },
        data: { finalScore: 0 }
      })
    )

    await expect(deletion).to.be.rejectedWith(ConflictFoundException)
    expect(await groupExists(groupId)).to.equal(true)
  })

  it('waits for an in-progress submission and then blocks deletion', async () => {
    const { groupId, assignmentId } = await createBlueprintSection()

    const { deletion } = await deleteWhileWriting(groupId, (tx) =>
      tx.submission.create({ data: submissionData(assignmentId) })
    )

    await expect(deletion).to.be.rejectedWith(ConflictFoundException)
    expect(await groupExists(groupId)).to.equal(true)
    expect(await db.submission.count({ where: { assignmentId } })).to.equal(1)
  })

  it('waits for an in-progress assignment creation and checks its records', async () => {
    const { groupId } = await createBlueprintSection()
    let newAssignmentId = 0

    const { deletion } = await deleteWhileWriting(groupId, async (tx) => {
      const assignment = await createAssignment(tx, groupId)
      newAssignmentId = assignment.id
      await tx.submission.create({ data: submissionData(assignment.id) })
    })

    await expect(deletion).to.be.rejectedWith(ConflictFoundException)
    expect(await groupExists(groupId)).to.equal(true)
    expect(
      await db.submission.count({ where: { assignmentId: newAssignmentId } })
    ).to.equal(1)
  })

  it('keeps deleting a regular course even when its assignment has learning records', async () => {
    const { groupId, assignmentId } = await createSection(null)
    await db.submission.create({ data: submissionData(assignmentId) })

    await deleteSection(groupId)

    expect(await groupExists(groupId)).to.equal(false)
  })
})
