import { Controller, Get, HttpStatus, Res } from '@nestjs/common'
import { ApiExcludeController } from '@nestjs/swagger'
import type { Response } from 'express'
import { AuthNotNeededIfPublic, UseDisableAdminGuard } from '@libs/auth'
import { HealthService } from './health.service'

/**
 * Kubernetes probe endpoints.
 * - `live`: the process is up (liveness). Checks no dependencies.
 * - `ready`: the database and Redis respond (startup, readiness).
 */
@ApiExcludeController()
@AuthNotNeededIfPublic()
@UseDisableAdminGuard()
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get('live')
  getLiveness() {
    return { status: 'ok' }
  }

  @Get('ready')
  async getReadiness(@Res({ passthrough: true }) response: Response) {
    if (!(await this.healthService.isReady())) {
      response.status(HttpStatus.SERVICE_UNAVAILABLE)
      return { status: 'unavailable' }
    }

    return { status: 'ok' }
  }
}
