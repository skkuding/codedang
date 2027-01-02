import { auth } from '@/libs/auth'
import { getFirstParam } from '@/libs/trim-params'
import { fetcherWithAuth } from '@/libs/utils'
import type { ContestTop, ProblemDataTop, ContestOrder } from '@/types/type'
import { getOngoingUpcomingContests } from '../_libs/apis'
import { ContestOverviewLayout } from './_components/ContestOverviewLayout'

export default async function ContestTop(
  props: PageProps<'/contest/[contestId]'>
) {
  const searchParams = await props.searchParams
  const session = await auth()
  const search = getFirstParam(searchParams.search) ?? ''
  const { contestId } = await props.params
  const data: ContestTop = await fetcherWithAuth
    .get(`contest/${contestId}`)
    .json()
  const problemData: ProblemDataTop = await fetcherWithAuth
    .get(`contest/${contestId}/problem`)
    .json()
  const orderedContests: ContestOrder[] = await getOngoingUpcomingContests(
    search,
    session
  )
  const contest: ContestTop = {
    ...data,
    startTime: new Date(data.startTime),
    endTime: new Date(data.endTime),
    registerDueTime: new Date(data.registerDueTime)
  }

  return (
    <ContestOverviewLayout
      contest={contest}
      isPreview={false}
      problemData={problemData}
      orderedContests={orderedContests}
      session={session}
      search={search}
    />
  )
}
