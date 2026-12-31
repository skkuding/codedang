import { Injectable } from '@nestjs/common'
import type { Policy, PolicyType } from '@prisma/client'
import { UnprocessableDataException } from '@libs/exception'
import { PrismaService } from '@libs/prisma'

export interface CurrentPolicy {
  id: number
  type: PolicyType
  version: string
}

const toVersionString = (v: Date): string => v.toISOString().slice(0, 10)

/**
 * Returns today's date in Korea Standard Time (KST, UTC+9) as a `Date`
 * fixed at that calendar day's UTC midnight, matching Prisma's representation
 * of `@db.Date` columns.
 */
const todayKstDate = (): Date => {
  const kstMs = Date.now() + 9 * 60 * 60 * 1000
  return new Date(new Date(kstMs).toISOString().slice(0, 10))
}

@Injectable()
export class PolicyService {
  constructor(private readonly prisma: PrismaService) {}

  async getCurrentPolicies(): Promise<CurrentPolicy[]> {
    const policies = await this.prisma.policy.findMany({
      where: { version: { lte: todayKstDate() } },
      orderBy: [{ type: 'asc' }, { version: 'desc' }]
    })
    const latest = new Map<PolicyType, Policy>()
    for (const p of policies) {
      if (!latest.has(p.type)) latest.set(p.type, p)
    }
    return [...latest.values()].map((p) => ({
      id: p.id,
      type: p.type,
      version: toVersionString(p.version)
    }))
  }

  async getPendingPolicies(userId: number): Promise<CurrentPolicy[]> {
    const current = await this.prisma.policy.findMany({
      where: { version: { lte: todayKstDate() } },
      orderBy: [{ type: 'asc' }, { version: 'desc' }]
    })
    const latestByType = new Map<PolicyType, Policy>()
    for (const p of current) {
      if (!latestByType.has(p.type)) latestByType.set(p.type, p)
    }
    if (latestByType.size === 0) return []

    const agreements = await this.prisma.userPolicyAgreement.findMany({
      where: { userId },
      select: { policyId: true, policy: { select: { type: true } } }
    })
    const agreedPolicyIds = new Set(agreements.map((a) => a.policyId))
    const agreedTypes = new Set(agreements.map((a) => a.policy.type))

    const pending: CurrentPolicy[] = []
    for (const p of latestByType.values()) {
      if (agreedPolicyIds.has(p.id)) continue
      if (!p.requiresReagreement && agreedTypes.has(p.type)) continue
      pending.push({
        id: p.id,
        type: p.type,
        version: toVersionString(p.version)
      })
    }
    return pending
  }

  async agreePolicies(userId: number, policyIds: number[]): Promise<void> {
    const current = await this.getCurrentPolicies()
    const currentIds = new Set(current.map((p) => p.id))
    for (const id of policyIds) {
      if (!currentIds.has(id)) {
        throw new UnprocessableDataException(
          `Policy ${id} is not the current version`
        )
      }
    }
    await this.prisma.userPolicyAgreement.createMany({
      data: policyIds.map((policyId) => ({ userId, policyId })),
      skipDuplicates: true
    })
  }

  async assertSignupAgreements(
    agreedPolicyIds: number[],
    isOver14: boolean
  ): Promise<CurrentPolicy[]> {
    if (isOver14 !== true) {
      throw new UnprocessableDataException('User must be at least 14 years old')
    }
    const current = await this.getCurrentPolicies()
    const agreedSet = new Set(agreedPolicyIds)
    for (const p of current) {
      if (!agreedSet.has(p.id)) {
        throw new UnprocessableDataException(
          `Missing agreement for current policy ${p.id} (${p.type})`
        )
      }
    }
    for (const id of agreedPolicyIds) {
      if (!current.some((p) => p.id === id)) {
        throw new UnprocessableDataException(
          `Policy ${id} is not the current version`
        )
      }
    }
    return current
  }
}
