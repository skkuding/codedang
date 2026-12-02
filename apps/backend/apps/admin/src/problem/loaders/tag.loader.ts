import { Injectable, Scope } from '@nestjs/common'
import type { Tag } from '@prisma/client'
import { EntityNotExistException } from '@libs/exception'
import { TagService } from '../services/tag.service'

// eslint-disable-next-line @typescript-eslint/no-require-imports
import DataLoader = require('dataloader')

@Injectable({ scope: Scope.REQUEST })
export class TagLoader extends DataLoader<number, Tag> {
  constructor(tagService: TagService) {
    super(async (ids) => {
      const tags = await tagService.getTagsByIds(ids)
      const tagMap = new Map(tags.map((tag) => [tag.id, tag]))

      return ids.map(
        (id) => tagMap.get(id) ?? new EntityNotExistException('Tag')
      )
    })
  }
}
