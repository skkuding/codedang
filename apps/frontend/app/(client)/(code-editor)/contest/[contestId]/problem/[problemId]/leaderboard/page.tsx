import { FetchErrorFallback } from '@/components/FetchErrorFallback'
import { TanstackQueryErrorBoundary } from '@/components/TanstackQueryErrorBoundary'
import { Suspense } from 'react'
import {
  LeaderboardPaginatedTable,
  LeaderboardPaginatedTableFallback
} from './_components/LeaderboardPaginatedTable'

export default async function LeaderboardPage(
  props: PageProps<'/contest/[contestId]/problem/[problemId]/leaderboard'>
) {
  const { contestId } = await props.params

  return (
    <TanstackQueryErrorBoundary fallback={FetchErrorFallback}>
      <Suspense fallback={<LeaderboardPaginatedTableFallback />}>
        <LeaderboardPaginatedTable contestId={Number(contestId)} />
      </Suspense>
    </TanstackQueryErrorBoundary>
  )
}
