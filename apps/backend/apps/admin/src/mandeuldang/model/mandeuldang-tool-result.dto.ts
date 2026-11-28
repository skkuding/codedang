import { Type } from 'class-transformer'
import {
  IsArray,
  IsBoolean,
  IsDefined,
  IsNumber,
  IsOptional,
  IsString,
  ValidateIf,
  ValidateNested,
  ArrayUnique,
  Equals,
  IsInt,
  Min
} from 'class-validator'

export class GeneratorTestcaseErrorDto {
  @IsNumber()
  index!: number

  @IsString()
  message!: string

  @IsOptional()
  @IsString()
  stderr?: string
}

export class GeneratorToolResultDto {
  @IsNumber()
  generatedCount!: number

  @IsNumber()
  requestedCount!: number

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => GeneratorTestcaseErrorDto)
  errors?: GeneratorTestcaseErrorDto[]

  @IsOptional()
  @IsArray()
  @IsNumber({}, { each: true })
  testcaseIds?: number[]
}

export class GeneratorResultDto {
  @IsString()
  messageId!: string

  @IsNumber()
  problemId!: number

  @IsString()
  toolType!: string

  @IsNumber()
  resultCode!: number

  @ValidateIf((msg) => msg.resultCode === 0)
  @IsDefined()
  @ValidateNested()
  @Type(() => GeneratorToolResultDto)
  toolResult?: GeneratorToolResultDto

  @IsString()
  error!: string
}

export class ValidatorTestcaseResultDto {
  @IsNumber()
  testcaseId!: number

  @IsBoolean()
  isValid!: boolean

  @IsOptional()
  @IsString()
  message?: string

  @IsOptional()
  @IsString()
  stderr?: string
}

export class ValidatorToolResultDto {
  @IsBoolean()
  isAllValid!: boolean

  @IsNumber()
  testcaseCount!: number

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ValidatorTestcaseResultDto)
  results!: ValidatorTestcaseResultDto[]
}

export class ValidatorResultDto {
  @IsString()
  messageId!: string

  @IsNumber()
  problemId!: number

  @IsString()
  toolType!: string

  @IsNumber()
  resultCode!: number

  @ValidateIf((msg) => msg.resultCode === 0)
  @IsDefined()
  @ValidateNested()
  @Type(() => ValidatorToolResultDto)
  toolResult?: ValidatorToolResultDto

  @IsString()
  error!: string
}

export class SolutionTestcaseErrorDto {
  @IsInt()
  @Min(1)
  testcaseId!: number

  @IsString()
  message!: string

  @IsOptional()
  @IsString()
  stderr?: string
}

export class SolutionToolResultDto {
  @IsInt()
  @Min(0)
  generatedCount!: number

  @IsInt()
  @Min(1)
  requestedCount!: number

  @IsArray()
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  testcaseIds!: number[]

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SolutionTestcaseErrorDto)
  errors?: SolutionTestcaseErrorDto[]
}

export class SolutionResultDto {
  @IsString()
  messageId!: string

  @IsInt()
  @Min(1)
  problemId!: number

  @Equals('solution')
  toolType!: string

  @IsInt()
  resultCode!: number

  @ValidateIf((msg) => msg.resultCode === 0 || msg.toolResult != null)
  @IsDefined()
  @ValidateNested()
  @Type(() => SolutionToolResultDto)
  toolResult?: SolutionToolResultDto

  @IsString()
  error!: string
}
