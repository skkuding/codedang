import { Field, Int, ObjectType, OmitType } from '@nestjs/graphql'
import { CollaboratorRole, Problem } from '@admin/@generated'

/**
 * Mandeuldang problem returned by list and detail queries.
 * Relation and computed fields are populated only by the detail query
 * and are left undefined in list queries.
 */
@ObjectType()
export class MandeuldangProblemOutput extends OmitType(Problem, [
  'visibleLockTime'
] as const) {
  @Field(() => CollaboratorRole, {
    nullable: true,
    description:
      'Collaboration role of the requester. Null if the requester is not an Owner, Editor, or Reviewer.'
  })
  myRole!: keyof typeof CollaboratorRole | null

  @Field(() => Int, {
    nullable: true,
    description:
      'Number of uploaded test files, counted individually rather than as in/out pairs.'
  })
  testFileCount?: number | null

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Whether the problem can be published. Computed only in the detail query.'
  })
  canPublish?: boolean | null

  @Field(() => [String], {
    nullable: true,
    description:
      'Missing items when canPublish is false (STATEMENT, SOLUTION, TEST_FILES).'
  })
  missingForPublish?: string[] | null
}
