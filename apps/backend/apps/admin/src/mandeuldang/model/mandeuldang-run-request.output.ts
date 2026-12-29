import { ObjectType, OmitType } from '@nestjs/graphql'
import { MandeuldangRunRequest } from '@admin/@generated'

@ObjectType()
export class MandeuldangRunRequestOutput extends OmitType(
  MandeuldangRunRequest,
  ['problem', 'requester'] as const
) {}
