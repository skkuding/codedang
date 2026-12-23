import { CACHE_MANAGER } from '@nestjs/cache-manager'
import { HttpStatus } from '@nestjs/common'
import { Test, type TestingModule } from '@nestjs/testing'
import { expect } from 'chai'
import type { Response } from 'express'
import { stub, type SinonStub } from 'sinon'
import { PrismaService } from '@libs/prisma'
import { HealthController } from './health.controller'
import { HealthService } from './health.service'

describe('HealthController', () => {
  let healthController: HealthController
  let queryDatabase: SinonStub
  let queryCache: SinonStub
  let aggregateCacheGet: SinonStub
  let response: Response

  beforeEach(async () => {
    queryDatabase = stub().resolves([{ value: 1 }])
    queryCache = stub().resolves(undefined)
    aggregateCacheGet = stub().resolves(undefined)
    response = {
      status: stub()
    } as unknown as Response

    const app: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        HealthService,
        {
          provide: PrismaService,
          useValue: { $queryRaw: queryDatabase }
        },
        {
          provide: CACHE_MANAGER,
          useValue: {
            get: aggregateCacheGet,
            stores: [{ get: queryCache }]
          }
        }
      ]
    }).compile()

    healthController = app.get<HealthController>(HealthController)
  })

  describe('liveness', () => {
    it('should report alive without checking dependencies', () => {
      queryDatabase.rejects(new Error('Database unavailable'))
      queryCache.rejects(new Error('Redis unavailable'))

      expect(healthController.getLiveness()).to.deep.equal({ status: 'ok' })
      expect(queryDatabase.notCalled).to.be.true
      expect(queryCache.notCalled).to.be.true
    })
  })

  describe('readiness', () => {
    it('should report ready when dependencies are available', async () => {
      expect(await healthController.getReadiness(response)).to.deep.equal({
        status: 'ok'
      })
    })

    it('should report unavailable when the database is unavailable', async () => {
      queryDatabase.rejects(new Error('Database unavailable'))

      expect(await healthController.getReadiness(response)).to.deep.equal({
        status: 'unavailable'
      })
      expect(
        (response.status as SinonStub).calledWith(
          HttpStatus.SERVICE_UNAVAILABLE
        )
      ).to.be.true
    })

    it('should report unavailable when Redis is unavailable', async () => {
      queryCache.rejects(new Error('Redis unavailable'))

      expect(await healthController.getReadiness(response)).to.deep.equal({
        status: 'unavailable'
      })
      expect(
        (response.status as SinonStub).calledWith(
          HttpStatus.SERVICE_UNAVAILABLE
        )
      ).to.be.true
      expect(aggregateCacheGet.notCalled).to.be.true
    })
  })
})
