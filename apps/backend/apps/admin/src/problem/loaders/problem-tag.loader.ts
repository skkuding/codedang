import { Injectable, Scope } from '@nestjs/common'
import type { ProblemTag } from '@prisma/client'
import * as DataLoader from 'dataloader'
import { TagService } from '../services/tag.service'

@Injectable({ scope: Scope.REQUEST })
export class ProblemTagLoader extends DataLoader<number, ProblemTag[]> {
  constructor(tagService: TagService) {
    super(async (ids) => {
      const problemTags = await tagService.getProblemTagsByProblemIds(ids)

      const problemTagMap = new Map<number, ProblemTag[]>()

      for (const problemTag of problemTags) {
        const tags = problemTagMap.get(problemTag.problemId) ?? []
        tags.push(problemTag)
        problemTagMap.set(problemTag.problemId, tags)
      }

      return ids.map((id) => problemTagMap.get(id) ?? [])
    })
  }
}
