import { Field, InputType, Int } from '@nestjs/graphql'
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Min
} from 'class-validator'

const NOT_BLANK = /\S/

/**
 * All fields except courseTitle are copied to the CourseInfo of each new section.
 */
@InputType()
export class BlueprintCourseInput {
  @Field(() => String, { nullable: false })
  @IsString()
  @IsNotEmpty()
  @Matches(NOT_BLANK, { message: 'courseTitle must not be blank' })
  courseTitle: string

  @Field(() => String, { nullable: false })
  @IsString()
  @IsNotEmpty()
  @Matches(NOT_BLANK, { message: 'courseNum must not be blank' })
  courseNum: string

  @Field(() => String, { nullable: false })
  @IsString()
  @IsNotEmpty()
  @Matches(NOT_BLANK, { message: 'semester must not be blank' })
  semester: string

  @Field(() => Int, { nullable: false })
  @IsInt()
  @Min(1)
  week: number

  @Field(() => String, { nullable: false })
  @IsString()
  @IsNotEmpty()
  @Matches(NOT_BLANK, { message: 'professor must not be blank' })
  professor: string

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  email?: string

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  website?: string

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  office?: string

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  phoneNum?: string
}
