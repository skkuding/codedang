import { Module } from '@nestjs/common'
import {
  PolicyController,
  UserPolicyAgreementController
} from './policy.controller'
import { PolicyService } from './policy.service'

@Module({
  controllers: [PolicyController, UserPolicyAgreementController],
  providers: [PolicyService],
  exports: [PolicyService]
})
export class PolicyModule {}
