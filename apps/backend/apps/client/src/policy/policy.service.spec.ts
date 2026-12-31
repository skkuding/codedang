import { Test, type TestingModule } from '@nestjs/testing'
import { PolicyType } from '@prisma/client'
import { expect } from 'chai'
import * as chai from 'chai'
import chaiAsPromised from 'chai-as-promised'
import { stub } from 'sinon'
import { UnprocessableDataException } from '@libs/exception'
import { PrismaService } from '@libs/prisma'
import { PolicyService } from './policy.service'

chai.use(chaiAsPromised)

const makePolicy = (
  id: number,
  type: PolicyType,
  version: string,
  requiresReagreement = true
) => ({
  id,
  type,
  version: new Date(version),
  requiresReagreement,
  createTime: new Date()
})

const db = {
  policy: { findMany: stub() },
  userPolicyAgreement: {
    findMany: stub(),
    createMany: stub().resolves({ count: 0 })
  }
}

describe('PolicyService', () => {
  let service: PolicyService

  beforeEach(async () => {
    db.policy.findMany.reset()
    db.userPolicyAgreement.findMany.reset()
    db.userPolicyAgreement.createMany.resetHistory()
    const module: TestingModule = await Test.createTestingModule({
      providers: [PolicyService, { provide: PrismaService, useValue: db }]
    }).compile()
    service = module.get(PolicyService)
  })

  describe('getCurrentPolicies', () => {
    it('returns the latest effective version per type', async () => {
      db.policy.findMany.resolves([
        makePolicy(10, PolicyType.Privacy, '2026-12-01'),
        makePolicy(8, PolicyType.Privacy, '2025-06-01'),
        makePolicy(5, PolicyType.TermsOfService, '2025-01-01')
      ])
      const result = await service.getCurrentPolicies()
      expect(result).to.deep.equal([
        { id: 10, type: PolicyType.Privacy, version: '2026-12-01' },
        { id: 5, type: PolicyType.TermsOfService, version: '2025-01-01' }
      ])
    })
  })

  describe('getPendingPolicies', () => {
    const terms = makePolicy(1, PolicyType.TermsOfService, '2026-12-01', true)
    const privacy = makePolicy(2, PolicyType.Privacy, '2026-12-01', true)

    it('returns all current policies for a brand-new user', async () => {
      db.policy.findMany.resolves([terms, privacy])
      db.userPolicyAgreement.findMany.resolves([])
      const result = await service.getPendingPolicies(42)
      expect(result.map((p) => p.id)).to.deep.equal([1, 2])
    })

    it('returns empty when user has agreed to every current policy', async () => {
      db.policy.findMany.resolves([terms, privacy])
      db.userPolicyAgreement.findMany.resolves([
        { policyId: 1, policy: { type: PolicyType.TermsOfService } },
        { policyId: 2, policy: { type: PolicyType.Privacy } }
      ])
      expect(await service.getPendingPolicies(42)).to.deep.equal([])
    })

    it('skips a new non-reagreement version when the user has any prior agreement of that type', async () => {
      const newPrivacy = makePolicy(3, PolicyType.Privacy, '2026-12-05', false)
      db.policy.findMany.resolves([terms, newPrivacy])
      db.userPolicyAgreement.findMany.resolves([
        { policyId: 1, policy: { type: PolicyType.TermsOfService } },
        { policyId: 2, policy: { type: PolicyType.Privacy } }
      ])
      expect(await service.getPendingPolicies(42)).to.deep.equal([])
    })

    it('requires re-agreement when requiresReagreement=true even if the old version was agreed', async () => {
      const newTerms = makePolicy(
        3,
        PolicyType.TermsOfService,
        '2026-12-05',
        true
      )
      db.policy.findMany.resolves([newTerms, privacy])
      db.userPolicyAgreement.findMany.resolves([
        { policyId: 1, policy: { type: PolicyType.TermsOfService } },
        { policyId: 2, policy: { type: PolicyType.Privacy } }
      ])
      const result = await service.getPendingPolicies(42)
      expect(result.map((p) => p.id)).to.deep.equal([3])
    })
  })

  describe('agreePolicies', () => {
    it('rejects an id that is not a current policy', async () => {
      db.policy.findMany.resolves([
        makePolicy(1, PolicyType.TermsOfService, '2026-12-01'),
        makePolicy(2, PolicyType.Privacy, '2026-12-01')
      ])
      await expect(service.agreePolicies(42, [1, 999])).to.be.rejectedWith(
        UnprocessableDataException
      )
      expect(db.userPolicyAgreement.createMany.called).to.be.false
    })

    it('uses skipDuplicates so a replay keeps the first agreedAt', async () => {
      db.policy.findMany.resolves([
        makePolicy(1, PolicyType.TermsOfService, '2026-12-01'),
        makePolicy(2, PolicyType.Privacy, '2026-12-01')
      ])
      await service.agreePolicies(42, [1, 2])
      const args = db.userPolicyAgreement.createMany.firstCall.args[0]
      expect(args.skipDuplicates).to.be.true
      expect(args.data).to.deep.equal([
        { userId: 42, policyId: 1 },
        { userId: 42, policyId: 2 }
      ])
    })
  })

  describe('assertSignupAgreements', () => {
    beforeEach(() => {
      db.policy.findMany.resolves([
        makePolicy(1, PolicyType.TermsOfService, '2026-12-01'),
        makePolicy(2, PolicyType.Privacy, '2026-12-01')
      ])
    })

    it('throws when isOver14 is false', async () => {
      await expect(
        service.assertSignupAgreements([1, 2], false)
      ).to.be.rejectedWith(UnprocessableDataException)
    })

    it('throws when any current policy is missing', async () => {
      await expect(
        service.assertSignupAgreements([1], true)
      ).to.be.rejectedWith(UnprocessableDataException)
    })

    it('throws when a non-current id is included', async () => {
      await expect(
        service.assertSignupAgreements([1, 2, 999], true)
      ).to.be.rejectedWith(UnprocessableDataException)
    })

    it('passes with the full current set', async () => {
      const result = await service.assertSignupAgreements([1, 2], true)
      expect(result.map((p) => p.id)).to.deep.equal([1, 2])
    })
  })
})
