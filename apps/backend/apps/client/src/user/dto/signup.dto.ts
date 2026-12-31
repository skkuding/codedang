import { JobType } from '@prisma/client'
import {
  ArrayNotEmpty,
  IsAlphanumeric,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  Matches
} from 'class-validator'

export class SignUpDto {
  @IsAlphanumeric()
  @IsNotEmpty()
  readonly username: string

  @IsString()
  @IsNotEmpty()
  readonly password: string

  @IsEmail()
  @IsNotEmpty()
  readonly email: string

  @Matches(/^[가-힣a-zA-Z \s]+$/)
  @IsNotEmpty()
  readonly realName: string

  @IsString()
  @IsNotEmpty()
  readonly nickname: string

  @IsEnum(JobType)
  @IsNotEmpty()
  readonly jobType: JobType

  @IsOptional()
  @IsNumberString()
  readonly studentId?: string

  @IsOptional()
  @IsString()
  readonly college?: string

  @IsOptional()
  @IsString()
  readonly major?: string

  @IsOptional()
  @IsString()
  readonly oauthToken?: string

  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  readonly agreedPolicyIds: number[]

  @IsBoolean()
  readonly isOver14: boolean
}
