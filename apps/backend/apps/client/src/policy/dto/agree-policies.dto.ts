import { ArrayNotEmpty, IsArray, IsInt } from 'class-validator'

export class AgreePoliciesDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  readonly policyIds: number[]
}
