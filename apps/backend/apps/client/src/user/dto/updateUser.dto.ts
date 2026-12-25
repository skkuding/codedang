import {
  IsOptional,
  IsString,
  IsNumberString,
  Matches,
  IsUrl,
  IsEmpty
} from 'class-validator'

export class UpdateUserDto {
  @IsOptional()
  @IsString()
  readonly password?: string

  @IsOptional()
  @IsString()
  readonly newPassword?: string

  @IsOptional()
  @Matches(/^[가-힣a-zA-Z \s]+$/)
  @IsString()
  readonly realName?: string

  @IsOptional()
  @IsString()
  readonly nickname?: string

  @IsOptional()
  @IsUrl()
  readonly profileImageUrl?: string

  @IsOptional()
  @IsNumberString()
  @IsEmpty({ message: 'studentId cannot be updated' })
  readonly studentId?: never

  @IsOptional()
  @IsString()
  readonly college?: string

  @IsOptional()
  @IsString()
  readonly major?: string
}
