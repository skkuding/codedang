import { ObjectType, OmitType } from '@nestjs/graphql'
import { BlueprintCourse } from '@admin/@generated'

/**
 * Omits relations that are not loaded, and `_count`, which is non-null and would
 * fail the GraphQL response when missing.
 */
@ObjectType()
export class BlueprintCourseOutput extends OmitType(BlueprintCourse, [
  '_count',
  'createdBy',
  'courseInfo',
  'blueprintAssignment'
] as const) {}
