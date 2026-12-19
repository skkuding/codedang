import { beforeEach, describe, expect, it, vi } from 'vitest'
import AssignmentEdit from '../[blueprintId]/assignment/[blueprintAssignmentId]/edit/page'
import AssignmentDetail from '../[blueprintId]/assignment/[blueprintAssignmentId]/page'
import ExerciseEdit from '../[blueprintId]/exercise/[blueprintAssignmentId]/edit/page'
import ExerciseDetail from '../[blueprintId]/exercise/[blueprintAssignmentId]/page'
import BlueprintLayout from '../[blueprintId]/layout'
import BlueprintEntry from '../[blueprintId]/page'
import BlueprintMissingId from '../page'

const server = vi.hoisted(() => ({
  auth: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('not-found')
  }),
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`)
  })
}))

vi.mock('next/navigation', () => ({
  notFound: server.notFound,
  redirect: server.redirect
}))
vi.mock('@/libs/auth', () => ({ auth: server.auth }))
vi.mock('../_components/BlueprintWorkspace', () => ({
  BlueprintWorkspace: () => null
}))
vi.mock('../_components/BlueprintRouteContent', () => ({
  BlueprintDetailRoute: () => null
}))
vi.mock('../_components/BlueprintEditRoute', () => ({
  BlueprintEditRoute: () => null
}))

beforeEach(() => {
  vi.clearAllMocks()
  server.auth.mockResolvedValue({ user: { id: 7 } })
})

describe('Blueprint static Course routes', () => {
  it('blocks the missing Blueprint ID instead of rendering a Course', () => {
    expect(() => BlueprintMissingId()).toThrow('not-found')
  })

  it('redirects the Blueprint entry to Assignment in the new namespace', async () => {
    await expect(
      BlueprintEntry({ params: Promise.resolve({ blueprintId: '51' }) })
    ).rejects.toThrow('redirect:/admin/course/blueprint/51/assignment')
  })

  it.each(['0', '01', 'invalid', '9007199254740992'])(
    'rejects the invalid Blueprint ID before authentication: %s',
    async (blueprintId) => {
      const params = Promise.resolve({ blueprintId })
      await expect(BlueprintEntry({ params })).rejects.toThrow('not-found')
      await expect(BlueprintLayout({ children: null, params })).rejects.toThrow(
        'not-found'
      )
      expect(server.auth).not.toHaveBeenCalled()
    }
  )

  it('uses the new Blueprint base for the layout authentication fallback', async () => {
    server.auth.mockResolvedValue(null)
    await expect(
      BlueprintLayout({
        children: null,
        params: Promise.resolve({ blueprintId: '51' })
      })
    ).rejects.toThrow(
      'redirect:/login?redirectUrl=%2Fadmin%2Fcourse%2Fblueprint%2F51'
    )
  })

  it.each([AssignmentDetail, ExerciseDetail, AssignmentEdit, ExerciseEdit])(
    'keeps the original content ID separate from the Blueprint ID',
    async (page) => {
      const result = await page({
        params: Promise.resolve({ blueprintAssignmentId: '191' })
      })
      expect(result.props.assignmentId).toBe(191)
      await expect(
        page({ params: Promise.resolve({ blueprintAssignmentId: 'invalid' }) })
      ).rejects.toThrow('not-found')
    }
  )
})
