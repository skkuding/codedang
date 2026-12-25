import { Reflector } from '@nestjs/core'
import { Test, type TestingModule } from '@nestjs/testing'
import { Language, Role } from '@prisma/client'
import { expect } from 'chai'
import { stub } from 'sinon'
import {
  AuthenticatedUser,
  RolesService,
  type AuthenticatedRequest
} from '@libs/auth'
import { ForbiddenAccessException } from '@libs/exception'
import { GROUP_LEADER_NOT_NEEDED_KEY } from '../../../../libs/auth/src/guard.decorator'
import { CheckResolver } from './check.resolver'
import { CheckService } from './check.service'

const user = new AuthenticatedUser(1, 'professor', Role.User)
const req = { user } as AuthenticatedRequest
const checkInput = {
  language: Language.Python3,
  minTokens: 12,
  enableMerging: false,
  useJplagClustering: true
}

const checkService = {
  checkAssignmentProblem: stub(),
  checkBlueprintAssignmentProblem: stub(),
  getCheckRequests: stub(),
  getCheckResultsById: stub(),
  getCheckResultsByAssignmentProblemId: stub(),
  getCluster: stub(),
  getDetails: stub(),
  getBlueprintCheckRequests: stub(),
  getBlueprintCheckResultsById: stub(),
  getBlueprintCluster: stub(),
  getBlueprintDetails: stub()
}

describe('CheckResolver', () => {
  let resolver: CheckResolver

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CheckResolver,
        { provide: CheckService, useValue: checkService },
        { provide: RolesService, useValue: {} }
      ]
    }).compile()

    resolver = module.get<CheckResolver>(CheckResolver)
  })

  afterEach(() => {
    Object.values(checkService).forEach((method) => method.reset())
  })

  it('should be defined', () => {
    expect(resolver).to.be.ok
  })

  describe('checkBlueprintAssignmentSubmissions', () => {
    it('should delegate the blueprint target and authenticated user', async () => {
      const check = { id: 1, assignments: [{ assignmentId: 10 }] }
      checkService.checkBlueprintAssignmentProblem.resolves(check)

      expect(
        await resolver.checkBlueprintAssignmentSubmissions(
          req,
          checkInput,
          3,
          5,
          7
        )
      ).to.equal(check)
      expect(
        checkService.checkBlueprintAssignmentProblem.calledOnceWithExactly({
          user,
          checkInput,
          problemId: 3,
          blueprintAssignmentId: 5,
          blueprintId: 7
        })
      ).to.be.true
    })

    it('should skip the group leader guard, since a blueprint has no groupId', () => {
      expect(
        new Reflector().getAllAndOverride(GROUP_LEADER_NOT_NEEDED_KEY, [
          CheckResolver.prototype.checkBlueprintAssignmentSubmissions,
          CheckResolver
        ])
      ).to.equal(true)
    })

    it('should keep the group leader guard on group-scoped checks', () => {
      expect(
        new Reflector().getAllAndOverride(GROUP_LEADER_NOT_NEEDED_KEY, [
          CheckResolver.prototype.checkAssignmentSubmissions,
          CheckResolver
        ])
      ).to.not.equal(true)
    })

    it('should propagate service failures', async () => {
      checkService.checkBlueprintAssignmentProblem.rejects(
        new ForbiddenAccessException('Only blueprint leader')
      )
      await expect(
        resolver.checkBlueprintAssignmentSubmissions(req, checkInput, 3, 5, 7)
      ).to.be.rejectedWith(ForbiddenAccessException)
    })
  })

  describe('group check queries', () => {
    for (const query of [
      'getCheckRequests',
      'overviewCheckByRequestId',
      'getCluster',
      'getCheckResultDetails'
    ] as const) {
      it(`${query} keeps the group leader guard`, () => {
        expect(
          new Reflector().getAllAndOverride(GROUP_LEADER_NOT_NEEDED_KEY, [
            CheckResolver.prototype[query],
            CheckResolver
          ])
        ).to.not.equal(true)
      })
    }
  })

  describe('blueprint check queries', () => {
    const queries = [
      {
        query: 'getBlueprintCheckRequests',
        method: 'getBlueprintCheckRequests',
        call: () => resolver.getBlueprintCheckRequests(req, 3, 5, 7),
        input: { user, problemId: 3, blueprintAssignmentId: 5, blueprintId: 7 }
      },
      {
        query: 'overviewBlueprintCheckByRequestId',
        method: 'getBlueprintCheckResultsById',
        call: () =>
          resolver.overviewBlueprintCheckByRequestId(req, 3, 7, 10, null),
        input: { user, checkId: 3, blueprintId: 7, take: 10, cursor: null }
      },
      {
        query: 'getBlueprintCluster',
        method: 'getBlueprintCluster',
        call: () => resolver.getBlueprintCluster(req, 7, 3),
        input: { user, blueprintId: 7, clusterId: 3 }
      },
      {
        query: 'getBlueprintCheckResultDetails',
        method: 'getBlueprintDetails',
        call: () => resolver.getBlueprintCheckResultDetails(req, 7, 3),
        input: { user, blueprintId: 7, resultId: 3 }
      }
    ] as const

    for (const { query, method, call, input } of queries) {
      it(`${query} delegates the blueprint scope and authenticated user`, async () => {
        const result = {}
        checkService[method].resolves(result)

        expect(await call()).to.equal(result)
        expect(checkService[method].calledOnceWithExactly(input)).to.be.true
      })

      it(`${query} skips the group leader guard`, () => {
        expect(
          new Reflector().getAllAndOverride(GROUP_LEADER_NOT_NEEDED_KEY, [
            CheckResolver.prototype[query],
            CheckResolver
          ])
        ).to.equal(true)
      })
    }
  })
})
