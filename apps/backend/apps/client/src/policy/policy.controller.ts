import { Body, Controller, Get, Post, Req } from '@nestjs/common'
import { AuthenticatedRequest, AuthNotNeededIfPublic } from '@libs/auth'
import { AgreePoliciesDto } from './dto/agree-policies.dto'
import { PolicyService } from './policy.service'

@Controller('policy')
export class PolicyController {
  constructor(private readonly policyService: PolicyService) {}

  @Get()
  @AuthNotNeededIfPublic()
  async getCurrentPolicies() {
    return this.policyService.getCurrentPolicies()
  }
}

@Controller('user/policy-agreement')
export class UserPolicyAgreementController {
  constructor(private readonly policyService: PolicyService) {}

  @Get('pending')
  async getPending(@Req() req: AuthenticatedRequest) {
    return this.policyService.getPendingPolicies(req.user.id)
  }

  @Post()
  async agree(
    @Req() req: AuthenticatedRequest,
    @Body() body: AgreePoliciesDto
  ) {
    await this.policyService.agreePolicies(req.user.id, body.policyIds)
  }
}
