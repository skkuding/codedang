// apps/backend/apps/client/src/course/qna/dto/qna.dto.ts
import { PartialType } from '@nestjs/swagger'
import { QnACategory } from '@prisma/client'
import { Transform } from 'class-transformer'
import {
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsBoolean
} from 'class-validator'

export class CreateCourseQnADto {
  @IsString()
  @IsNotEmpty()
  title: string

  @IsString()
  @IsNotEmpty()
  content: string

  @IsBoolean()
  @IsOptional()
  isPrivate?: boolean
}

// UpdateCourseQnADto 클래스 추가
export class UpdateCourseQnADto extends PartialType(CreateCourseQnADto) {}

export class CreateCourseQnACommentDto {
  @IsString()
  @IsNotEmpty()
  content: string
}

export class GetCourseQnAsFilterDto {
  @IsOptional()
  @IsNumber()
  @Transform(({ value }) => Number(value))
  week?: number

  @IsArray()
  @IsOptional()
  @IsEnum(QnACategory, { each: true })
  @Transform(({ value }) =>
    String(value)
      .split(',')
      .map((v) => v.trim())
      .filter((v) => v)
  )
  categories?: QnACategory[]

  @IsOptional()
  @IsArray()
  @IsNumber({}, { each: true })
  @Transform(({ value }) =>
    String(value)
      .split(',')
      .map((v) => Number(v.trim()))
      .filter((v) => !isNaN(v))
  )
  problemIds?: number[]

  @IsOptional()
  @IsBoolean()
  // toClassOnly: the global ValidationPipe (no transform) runs classToPlain, which would re-apply this to the boolean
  @Transform(({ value }) => value === 'true' || value === '1', {
    toClassOnly: true
  })
  isAnswered?: boolean

  @IsOptional()
  @IsString()
  search?: string
}
