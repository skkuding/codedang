import {
  BadRequestException,
  ForbiddenException,
  NotFoundException
} from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { CheckResultStatus, Language, Prisma, Role } from '@prisma/client'
import { expect } from 'chai'
import { stub } from 'sinon'
import type { CheckAMQPService } from '@libs/amqp'
import { AuthenticatedUser } from '@libs/auth'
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
import { BlueprintAccessService } from '@admin/blueprint-course/blueprint-access.service'
import { CheckPublicationService } from './check-pub.service'
import { CheckService } from './check.service'

const admin = new AuthenticatedUser(1, 'admin', Role.Admin)
const leader = new AuthenticatedUser(2, 'leader', Role.User)
const manager = new AuthenticatedUser(3, 'manager', Role.Manager)
const superAdmin = new AuthenticatedUser(4, 'superAdmin', Role.SuperAdmin)
const checkInput = {
  language: Language.Python3,
  minTokens: 12,
  enableMerging: false,
  useJplagClustering: true
}

describe('CheckService assignment targets', () => {
  const createService = () => {
    const prisma = {
      assignment: { findMany: stub().resolves([{ id: 10 }, { id: 11 }]) },
      checkRequest: { findMany: stub(), create: stub() },
      submission: { findMany: stub() }
    }
    const publish = { publishCheckRequestMessage: stub().resolves() }
    const service = new CheckService(
      prisma as unknown as PrismaService,
      publish as unknown as CheckPublicationService,
      {} as BlueprintAccessService
    )
    const savedAssignmentIds = () =>
      prisma.checkRequest.create.firstCall.args[0].data.assignments.create.map(
        ({ assignmentId }: { assignmentId: number }) => assignmentId
      )
    return { service, prisma, publish, savedAssignmentIds }
  }

  it('links a single assignment and publishes the saved record', async () => {
    const { service, prisma, publish, savedAssignmentIds } = createService()
    stub(service, 'validateAssignment').resolves()
    stub(service, 'validateRequest').resolves()
    const record = {
      id: 1,
      assignments: [{ checkRequestId: 1, assignmentId: 10 }],
      ...checkInput
    }
    prisma.checkRequest.create.resolves(record)
    await service.checkAssignmentProblem({
      user: leader,
      checkInput,
      assignmentId: 10,
      problemId: 1,
      groupId: 1
    })
    expect(savedAssignmentIds()).to.deep.equal([10])
    expect(
      prisma.checkRequest.create.firstCall.args[0].data
    ).not.to.have.property('assignmentId')
    expect(publish.publishCheckRequestMessage.firstCall.args[0]).to.deep.equal({
      check: record
    })
  })

  it('deduplicates multiple assignment IDs before saving', async () => {
    const { service, prisma, savedAssignmentIds } = createService()
    stub(service, 'validateAssignments').resolves()
    stub(service, 'validateRequest').resolves()
    prisma.checkRequest.create.resolves({ id: 1 })
    await service.checkAssignmentsProblem({
      user: admin,
      checkInput,
      problemId: 1,
      targets: [
        { assignmentId: 10, groupId: 1 },
        { assignmentId: 11, groupId: 1 },
        { assignmentId: 10, groupId: 1 }
      ]
    })
    expect(savedAssignmentIds()).to.deep.equal([10, 11])
  })

  for (const [role, user] of [
    ['User', leader],
    ['Manager', manager]
  ] as const) {
    it(`forbids ${role} from requesting a multi-assignment check`, async () => {
      const { service, prisma } = createService()
      const validateAssignments = stub(
        service,
        'validateAssignments'
      ).resolves()
      await expect(
        service.checkAssignmentsProblem({
          user,
          checkInput,
          problemId: 1,
          targets: [{ assignmentId: 10, groupId: 1 }]
        })
      ).to.be.rejectedWith(ForbiddenException)
      expect(validateAssignments.called).to.equal(false)
      expect(prisma.checkRequest.create.called).to.equal(false)
    })
  }

  it('allows SuperAdmin to request a multi-assignment check', async () => {
    const { service, prisma } = createService()
    stub(service, 'validateAssignments').resolves()
    stub(service, 'validateRequest').resolves()
    prisma.checkRequest.create.resolves({ id: 1 })
    await service.checkAssignmentsProblem({
      user: superAdmin,
      checkInput,
      problemId: 1,
      targets: [{ assignmentId: 10, groupId: 1 }]
    })
    expect(prisma.checkRequest.create.calledOnce).to.equal(true)
  })

  it('counts distinct users only within the requested assignments', async () => {
    const { service, prisma } = createService()
    prisma.submission.findMany.resolves([{ userId: 1 }, { userId: 2 }])
    await service.validateRequest({
      problemId: 1,
      language: Language.Python3,
      assignmentIds: [10, 11]
    })
    const args = prisma.submission.findMany.firstCall.args[0]
    expect(args.where.assignmentId).to.deep.equal({ in: [10, 11] })
    expect(args.where.userId).to.deep.equal({ not: null })
    expect(args.distinct).to.deep.equal(['userId'])
  })

  it('rejects a request when fewer than two users submitted', async () => {
    const { service, prisma } = createService()
    prisma.submission.findMany.resolves([{ userId: 1 }])
    await expect(
      service.validateRequest({
        problemId: 1,
        language: Language.Python3,
        assignmentIds: [10, 11]
      })
    ).to.be.rejectedWith(EntityNotExistException)
  })

  it('does not publish a request when a target assignment does not exist', async () => {
    const { service, prisma, publish } = createService()
    stub(service, 'validateRequest').resolves()
    prisma.checkRequest.create.rejects(
      new Prisma.PrismaClientKnownRequestError('Foreign key violation', {
        code: 'P2003',
        clientVersion: Prisma.prismaVersion.client,
        meta: {
          constraint: 'check_request_assignment_assignment_id_fkey'
        }
      })
    )
    await expect(
      service.checkProblem({
        userId: 1,
        checkInput,
        problemId: 1,
        idOptions: { assignmentIds: [10, 11] }
      })
    ).to.be.rejectedWith(EntityNotExistException)
    expect(publish.publishCheckRequestMessage.called).to.equal(false)
  })

  it('links no assignments for contest requests', async () => {
    const { service, prisma, savedAssignmentIds } = createService()
    stub(service, 'validateRequest').resolves()
    prisma.checkRequest.create.resolves({ id: 1 })
    await service.checkProblem({
      userId: 1,
      checkInput,
      problemId: 1,
      idOptions: { contestId: 3 }
    })
    expect(savedAssignmentIds()).to.deep.equal([])
  })

  it('rejects empty targets before creating a request', async () => {
    const { service, prisma } = createService()
    await expect(
      service.checkAssignmentsProblem({
        user: admin,
        checkInput,
        problemId: 1,
        targets: []
      })
    ).to.be.rejectedWith(BadRequestException)
    expect(prisma.checkRequest.create.called).to.equal(false)
  })
})

describe('CheckService blueprint assignment', () => {
  const past = new Date(Date.now() - 60_000)
  const future = new Date(Date.now() + 60_000)
  const copies = [
    { id: 10, groupId: 1 },
    { id: 11, groupId: 2 }
  ]
  const target = {
    user: leader,
    checkInput,
    blueprintAssignmentId: 5,
    problemId: 1,
    blueprintId: 7
  }

  const createService = () => {
    const prisma = {
      blueprintAssignment: {
        findFirst: stub().resolves({
          blueprintAssignmentProblem: [{ problemId: 1 }],
          assignment: copies
        })
      },
      assignmentProblem: {
        findMany: stub().resolves(
          copies.map(({ id, groupId }) => ({
            assignmentId: id,
            assignment: { groupId, dueTime: past }
          }))
        )
      },
      submission: {
        findMany: stub().resolves([{ userId: 1 }, { userId: 2 }])
      },
      checkRequest: { create: stub().resolves({ id: 1 }) }
    }
    const publish = { publishCheckRequestMessage: stub().resolves() }
    const access = { assertBlueprintLeader: stub().resolves() }
    const service = new CheckService(
      prisma as unknown as PrismaService,
      publish as unknown as CheckPublicationService,
      access as unknown as BlueprintAccessService
    )
    return { service, prisma, publish, access }
  }

  it('checks every linked copy in one request and publishes it', async () => {
    const { service, prisma, publish, access } = createService()
    const check = await service.checkBlueprintAssignmentProblem(target)

    expect(access.assertBlueprintLeader.calledOnceWithExactly(leader, 7)).to.be
      .true
    const { data } = prisma.checkRequest.create.firstCall.args[0]
    expect(data.problemId).to.equal(1)
    expect(data.userId).to.equal(leader.id)
    expect(
      data.assignments.create.map(
        ({ assignmentId }: { assignmentId: number }) => assignmentId
      )
    ).to.deep.equal([10, 11])
    expect(
      prisma.submission.findMany.firstCall.args[0].where.assignmentId
    ).to.deep.equal({ in: [10, 11] })
    expect(publish.publishCheckRequestMessage.firstCall.args[0]).to.deep.equal({
      check
    })
  })

  it('rejects a non-leader before reading the blueprint assignment', async () => {
    const { service, prisma, access } = createService()
    access.assertBlueprintLeader.rejects(
      new ForbiddenAccessException('Only blueprint leader')
    )
    await expect(
      service.checkBlueprintAssignmentProblem(target)
    ).to.be.rejectedWith(ForbiddenAccessException)
    expect(prisma.blueprintAssignment.findFirst.called).to.equal(false)
    expect(prisma.checkRequest.create.called).to.equal(false)
  })

  const rejections: [
    string,
    (prisma: ReturnType<typeof createService>['prisma']) => void,
    new (...args: never[]) => Error
  ][] = [
    [
      'the blueprint assignment is not in the blueprint',
      (prisma) => prisma.blueprintAssignment.findFirst.resolves(null),
      EntityNotExistException
    ],
    [
      'no section has a copy of the blueprint assignment',
      (prisma) =>
        prisma.blueprintAssignment.findFirst.resolves({
          blueprintAssignmentProblem: [{ problemId: 1 }],
          assignment: []
        }),
      EntityNotExistException
    ],
    [
      'a copy is missing the problem',
      (prisma) =>
        prisma.assignmentProblem.findMany.resolves([
          { assignmentId: 10, assignment: { groupId: 1, dueTime: past } }
        ]),
      EntityNotExistException
    ],
    [
      'a copy has not passed its due time',
      (prisma) =>
        prisma.assignmentProblem.findMany.resolves([
          { assignmentId: 10, assignment: { groupId: 1, dueTime: past } },
          { assignmentId: 11, assignment: { groupId: 2, dueTime: future } }
        ]),
      ForbiddenException
    ],
    [
      'fewer than two users submitted across the copies',
      (prisma) => prisma.submission.findMany.resolves([{ userId: 1 }]),
      EntityNotExistException
    ]
  ]

  for (const [reason, arrange, error] of rejections) {
    it(`creates no request when ${reason}`, async () => {
      const { service, prisma, publish } = createService()
      arrange(prisma)
      await expect(
        service.checkBlueprintAssignmentProblem(target)
      ).to.be.rejectedWith(error)
      expect(prisma.checkRequest.create.called).to.equal(false)
      expect(publish.publishCheckRequestMessage.called).to.equal(false)
    })
  }
})

describe('CheckService group scope', () => {
  let groupOneAssignment: number
  let groupTwoAssignment: number
  let service: CheckService
  let prisma: PrismaTestService
  let transaction: FlatTransactionClient

  before(async () => {
    const module = await Test.createTestingModule({
      providers: [
        CheckService,
        BlueprintAccessService,
        PrismaTestService,
        { provide: PrismaService, useExisting: PrismaTestService },
        {
          provide: CheckPublicationService,
          useValue: { publishCheckRequestMessage: stub().resolves() }
        }
      ]
    }).compile()
    service = module.get(CheckService)
    prisma = module.get(PrismaTestService)
    const firstAssignmentOf = async (groupId: number) =>
      (await prisma.assignment.findFirstOrThrow({ where: { groupId } })).id
    groupOneAssignment = await firstAssignmentOf(1)
    groupTwoAssignment = await firstAssignmentOf(2)
  })

  beforeEach(async () => {
    transaction = await prisma.$begin()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(service as any).prisma = transaction
    stub(service, 'validateRequest').resolves()
  })

  afterEach(async () => {
    await transaction.$rollback()
    ;(service.validateRequest as unknown as { restore: () => void }).restore()
  })

  after(async () => {
    await prisma.$disconnect()
  })

  const request = (assignmentIds: number[], problemId = 1) =>
    service.checkProblem({
      userId: 1,
      checkInput,
      problemId,
      idOptions: { assignmentIds }
    })

  it('hides a request that spans another group', async () => {
    const own = await request([groupOneAssignment])
    const crossGroup = await request([groupOneAssignment, groupTwoAssignment])
    const visible = await service.getCheckRequests({
      problemId: 1,
      assignmentId: groupOneAssignment,
      groupId: 1
    })
    expect(visible.map(({ id }) => id))
      .to.include(own.id)
      .and.not.include(crossGroup.id)
  })

  it('rejects an assignment that does not exist', async () => {
    await expect(request([groupOneAssignment, 999999])).to.be.rejectedWith(
      EntityNotExistException
    )
  })

  it('does not report a missing problem as a missing assignment', async () => {
    await expect(request([groupOneAssignment], 999999)).to.be.rejectedWith(
      UnprocessableDataException
    )
  })

  it('deletes every request that includes a deleted assignment', async () => {
    const untouched = await request([groupOneAssignment])
    const spanning = await request([groupOneAssignment, groupTwoAssignment])
    await transaction.assignment.delete({ where: { id: groupTwoAssignment } })
    const remaining = await transaction.checkRequest.findMany({
      where: { id: { in: [untouched.id, spanning.id] } },
      select: { id: true }
    })
    expect(remaining.map(({ id }) => id)).to.deep.equal([untouched.id])
  })
})

describe('CheckService blueprint check reads', () => {
  const blueprintQueries: [
    string,
    (service: CheckService) => Promise<unknown>
  ][] = [
    [
      'getBlueprintCheckRequests',
      (service) =>
        service.getBlueprintCheckRequests({
          user: leader,
          problemId: 1,
          blueprintAssignmentId: 5,
          blueprintId: 7
        })
    ],
    [
      'getBlueprintCheckResultsById',
      (service) =>
        service.getBlueprintCheckResultsById({
          user: leader,
          checkId: 1,
          blueprintId: 7,
          take: 10,
          cursor: null
        })
    ],
    [
      'getBlueprintCluster',
      (service) =>
        service.getBlueprintCluster({
          user: leader,
          blueprintId: 7,
          clusterId: 1
        })
    ],
    [
      'getBlueprintDetails',
      (service) =>
        service.getBlueprintDetails({
          user: leader,
          blueprintId: 7,
          resultId: 1
        })
    ]
  ]

  for (const [name, query] of blueprintQueries) {
    it(`${name} rejects a non-leader before reading any data`, async () => {
      const access = {
        assertBlueprintLeader: stub().rejects(
          new ForbiddenAccessException('Only blueprint leader')
        )
      }
      // any Prisma access would throw a TypeError instead
      const service = new CheckService(
        {} as PrismaService,
        {} as CheckPublicationService,
        access as unknown as BlueprintAccessService
      )
      await expect(query(service)).to.be.rejectedWith(ForbiddenAccessException)
      expect(access.assertBlueprintLeader.calledOnceWithExactly(leader, 7)).to
        .be.true
    })
  }
})

describe('CheckService blueprint scope', () => {
  let service: CheckService
  let prisma: PrismaTestService
  let transaction: FlatTransactionClient
  let blueprintId: number
  let otherBlueprintId: number
  let blueprintAssignmentId: number
  let copyOne: number
  let copyTwo: number
  let siblingCopy: number
  let otherCopy: number
  let plainAssignment: number

  before(async () => {
    const module = await Test.createTestingModule({
      providers: [
        CheckService,
        BlueprintAccessService,
        PrismaTestService,
        { provide: PrismaService, useExisting: PrismaTestService },
        { provide: CheckPublicationService, useValue: {} }
      ]
    }).compile()
    service = module.get(CheckService)
    prisma = module.get(PrismaTestService)
  })

  beforeEach(async () => {
    transaction = await prisma.$begin()
    const client = Object.assign(transaction, {
      getPaginator: prisma.getPaginator
    }) as unknown as PrismaService
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(service as any).prisma = client
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(service as any).blueprintAccess = new BlueprintAccessService(client)

    const createBlueprint = async () =>
      (
        await transaction.blueprintCourse.create({
          data: {
            courseTitle: 'title',
            courseNum: 'num',
            semester: '2026 Fall',
            professor: 'professor',
            createdById: leader.id
          }
        })
      ).id
    const createBlueprintAssignment = async (blueprintCourseId: number) =>
      (
        await transaction.blueprintAssignment.create({
          data: { blueprintCourseId, title: 'title', description: '' }
        })
      ).id
    const createAssignment = async (groupId: number, linkedTo: number | null) =>
      (
        await transaction.assignment.create({
          data: {
            groupId,
            blueprintAssignmentId: linkedTo,
            title: 'title',
            description: '',
            startTime: new Date(0),
            endTime: new Date(1)
          }
        })
      ).id

    blueprintId = await createBlueprint()
    otherBlueprintId = await createBlueprint()
    blueprintAssignmentId = await createBlueprintAssignment(blueprintId)
    copyOne = await createAssignment(1, blueprintAssignmentId)
    copyTwo = await createAssignment(2, blueprintAssignmentId)
    siblingCopy = await createAssignment(
      1,
      await createBlueprintAssignment(blueprintId)
    )
    otherCopy = await createAssignment(
      1,
      await createBlueprintAssignment(otherBlueprintId)
    )
    plainAssignment = await createAssignment(1, null)
  })

  afterEach(async () => {
    await transaction.$rollback()
  })

  after(async () => {
    await prisma.$disconnect()
  })

  const createRequest = async (
    assignmentIds: number[],
    { problemId = 1, createTime = new Date() } = {}
  ) =>
    (
      await transaction.checkRequest.create({
        data: {
          ...checkInput,
          problemId,
          createTime,
          result: CheckResultStatus.Completed,
          assignments: {
            create: assignmentIds.map((assignmentId) => ({ assignmentId }))
          }
        }
      })
    ).id

  const createResult = async (requestId: number) => {
    const cluster = await transaction.plagiarismCluster.create({
      data: { averageSimilarity: 0.9, strength: 0.5 }
    })
    const result = await transaction.checkResult.create({
      data: {
        requestId,
        clusterId: cluster.id,
        averageSimilarity: 0.9,
        maxSimilarity: 1,
        maxLength: 10,
        longestMatch: 5,
        matches: [],
        firstSimilarity: 0.8,
        secondSimilarity: 1
      }
    })
    return { resultId: result.id, clusterId: cluster.id }
  }

  const readResults = (
    checkId: number,
    { resultId, clusterId }: { resultId: number; clusterId: number },
    scopeId: number
  ) => [
    () =>
      service.getBlueprintCheckResultsById({
        user: leader,
        checkId,
        blueprintId: scopeId,
        take: 10,
        cursor: null
      }),
    () =>
      service.getBlueprintCluster({
        user: leader,
        blueprintId: scopeId,
        clusterId
      }),
    () =>
      service.getBlueprintDetails({
        user: leader,
        blueprintId: scopeId,
        resultId
      })
  ]

  it('lists only requests made entirely of copies, newest first', async () => {
    const oneSection = await createRequest([copyOne], {
      createTime: new Date('2026-01-01')
    })
    const allSections = await createRequest([copyOne, copyTwo], {
      createTime: new Date('2026-01-02')
    })
    await createRequest([copyOne, plainAssignment])
    await createRequest([copyOne, siblingCopy])
    await createRequest([copyOne, otherCopy])
    await createRequest([])
    await createRequest([copyOne], { problemId: 2 })

    const requests = await service.getBlueprintCheckRequests({
      user: leader,
      problemId: 1,
      blueprintAssignmentId,
      blueprintId
    })
    expect(requests.map(({ id }) => id)).to.deep.equal([
      allSections,
      oneSection
    ])
    // CheckRequest.problemId is non-null in the GraphQL schema
    expect(requests.map(({ problemId }) => problemId)).to.deep.equal([1, 1])
  })

  it('lists nothing for a blueprint assignment without copies', async () => {
    const { id } = await transaction.blueprintAssignment.create({
      data: {
        blueprintCourseId: blueprintId,
        title: 'title',
        description: ''
      }
    })

    expect(
      await service.getBlueprintCheckRequests({
        user: leader,
        problemId: 1,
        blueprintAssignmentId: id,
        blueprintId
      })
    ).to.deep.equal([])
  })

  it('rejects a blueprint assignment of another blueprint', async () => {
    await expect(
      service.getBlueprintCheckRequests({
        user: leader,
        problemId: 1,
        blueprintAssignmentId,
        blueprintId: otherBlueprintId
      })
    ).to.be.rejectedWith(EntityNotExistException)
  })

  it('reads the results of a request spanning several sections', async () => {
    const checkId = await createRequest([copyOne, copyTwo])
    const ids = await createResult(checkId)
    const [summary, cluster, details] = readResults(checkId, ids, blueprintId)

    expect(await summary()).to.have.nested.property('[0].id', ids.resultId)
    expect(await cluster()).to.have.property('id', ids.clusterId)
    expect(await details()).to.have.property('requestId', checkId)
  })

  for (const [reason, targets, scope] of [
    ['another blueprint asks', () => [copyOne], () => otherBlueprintId],
    [
      'it also covers another blueprint',
      () => [copyOne, otherCopy],
      () => blueprintId
    ],
    [
      'it also covers a plain assignment',
      () => [copyOne, plainAssignment],
      () => blueprintId
    ],
    ['it has no assignments', () => [], () => blueprintId]
  ] as const) {
    it(`hides the results of a request when ${reason}`, async () => {
      const checkId = await createRequest(targets())
      const ids = await createResult(checkId)
      const [summary, cluster, details] = readResults(checkId, ids, scope())

      await expect(summary()).to.be.rejectedWith(EntityNotExistException)
      await expect(cluster()).to.be.rejectedWith(NotFoundException)
      await expect(details()).to.be.rejectedWith(NotFoundException)
    })
  }
})

describe('CheckPublicationService assignment targets', () => {
  for (const assignmentIds of [[10], [10, 11], []]) {
    it(`publishes ${JSON.stringify(assignmentIds)} without a legacy assignmentId`, async () => {
      const publishCheckRequestMessage = stub().resolves()
      const service = new CheckPublicationService({
        publishCheckRequestMessage
      } as unknown as CheckAMQPService)
      const check = {
        id: 1,
        problemId: 1,
        userId: 1,
        ...checkInput,
        assignments: assignmentIds.map((assignmentId) => ({
          checkRequestId: 1,
          assignmentId
        })),
        contestId: assignmentIds.length === 0 ? 3 : null,
        workbookId: null,
        createTime: new Date(),
        result: CheckResultStatus.Pending
      }
      await service.publishCheckRequestMessage({ check })
      const message = publishCheckRequestMessage.firstCall.args[1]
      expect(message.assignmentIds).to.deep.equal(assignmentIds)
      expect(message).not.to.have.property('assignmentId')
      expect(message.contestId).to.equal(check.contestId)
    })
  }
})
