import {
  type ArgumentsHost,
  BadRequestException,
  ConflictException,
  type HttpException,
  InternalServerErrorException,
  NotFoundException,
  UnprocessableEntityException
} from '@nestjs/common'
import { BaseExceptionFilter } from '@nestjs/core'
import { Prisma } from '@prisma/client'
import { expect } from 'chai'
import { restore, stub } from 'sinon'
import { PrismaClientKnownRequestError } from '@libs/prisma-runtime'
import { EntityNotExistException } from './business.exception'
import { AdminExceptionFilter, ClientExceptionFilter } from './filter'

const createPrismaError = (
  code: string,
  meta?: Record<string, unknown>,
  message = 'Prisma error'
) =>
  new PrismaClientKnownRequestError(message, {
    code,
    clientVersion: Prisma.prismaVersion.client,
    meta
  })

describe('Exception filters', () => {
  afterEach(() => {
    restore()
  })

  describe('AdminExceptionFilter', () => {
    const filter = new AdminExceptionFilter()

    it('converts BusinessException to an HTTP exception', () => {
      const result = filter.catch(new EntityNotExistException('Problem'))
      expect(result).to.be.instanceOf(NotFoundException)
      expect(result.message).to.equal('Problem does not exist')
    })

    it('returns HttpException unchanged', () => {
      const error = new BadRequestException('Invalid input')
      expect(filter.catch(error)).to.equal(error)
    })

    it('converts unexpected errors to InternalServerErrorException', () => {
      const result = filter.catch(new Error('boom'))
      expect(result).to.be.instanceOf(InternalServerErrorException)
    })

    for (const [code, ExceptionClass] of [
      ['P2002', ConflictException],
      ['P2025', NotFoundException],
      ['P2003', UnprocessableEntityException],
      ['P2010', InternalServerErrorException]
    ] as const) {
      it(`maps Prisma ${code} errors to ${ExceptionClass.name}`, () => {
        const result = filter.catch(createPrismaError(code))
        expect(result).to.be.instanceOf(ExceptionClass)
        expect(result.message).to.equal('Prisma error')
      })
    }

    for (const [label, code, meta, expectedSuffix] of [
      [
        'legacy cause metadata',
        'P2025',
        { modelName: 'User', cause: 'Record to update not found.' },
        ' : on model "User", during "Record to update not found."'
      ],
      [
        'Prisma v7 P2025 operation metadata',
        'P2025',
        { modelName: 'User', operation: 'an update' },
        ' : on model "User", during "an update"'
      ],
      [
        'Prisma v7 driver adapter metadata',
        'P2003',
        {
          modelName: 'CheckRequest',
          driverAdapterError: {
            name: 'DriverAdapterError',
            cause: {
              kind: 'ForeignKeyConstraintViolation',
              constraint: {
                index: 'check_request_assignment_assignment_id_fkey'
              }
            }
          }
        },
        ' : on model "CheckRequest", during "ForeignKeyConstraintViolation"'
      ],
      [
        'modelName without cause metadata',
        'P2002',
        { modelName: 'User' },
        ' : on model "User"'
      ]
    ] as const) {
      it(`formats ${label} without undefined`, () => {
        const result = filter.catch(
          createPrismaError(code, meta, 'Base message')
        )
        expect(result.message).to.equal(`Base message${expectedSuffix}`)
        expect(result.message).not.to.include('undefined')
      })
    }
  })

  describe('ClientExceptionFilter', () => {
    const host = {} as ArgumentsHost

    it('forwards converted BusinessException to BaseExceptionFilter', () => {
      const superCatch = stub(BaseExceptionFilter.prototype, 'catch')
      const filter = new ClientExceptionFilter()

      filter.catch(new EntityNotExistException('Contest'), host)

      expect(superCatch.calledOnce).to.equal(true)
      const [forwarded, forwardedHost] = superCatch.firstCall.args
      expect(forwarded).to.be.instanceOf(NotFoundException)
      expect((forwarded as HttpException).message).to.equal(
        'Contest does not exist'
      )
      expect(forwardedHost).to.equal(host)
    })

    it('forwards converted PrismaClientKnownRequestError to BaseExceptionFilter', () => {
      const superCatch = stub(BaseExceptionFilter.prototype, 'catch')
      const filter = new ClientExceptionFilter()

      filter.catch(
        createPrismaError(
          'P2002',
          {
            modelName: 'User',
            driverAdapterError: {
              name: 'DriverAdapterError',
              cause: { kind: 'UniqueConstraintViolation' }
            }
          },
          'Unique failed'
        ),
        host
      )

      expect(superCatch.calledOnce).to.equal(true)
      const [forwarded] = superCatch.firstCall.args
      expect(forwarded).to.be.instanceOf(ConflictException)
      expect((forwarded as HttpException).message).to.equal(
        'Unique failed : on model "User", during "UniqueConstraintViolation"'
      )
    })

    it('forwards HttpException unchanged', () => {
      const superCatch = stub(BaseExceptionFilter.prototype, 'catch')
      const filter = new ClientExceptionFilter()
      const error = new BadRequestException('Bad request')

      filter.catch(error, host)

      expect(superCatch.calledOnceWithExactly(error, host)).to.equal(true)
    })

    it('forwards unexpected errors as InternalServerErrorException', () => {
      const superCatch = stub(BaseExceptionFilter.prototype, 'catch')
      const filter = new ClientExceptionFilter()

      filter.catch(new Error('HOLY thats bomb!!!!!!!!'), host)

      expect(superCatch.calledOnce).to.equal(true)
      const [forwarded] = superCatch.firstCall.args
      expect(forwarded).to.be.instanceOf(InternalServerErrorException)
    })
  })
})
