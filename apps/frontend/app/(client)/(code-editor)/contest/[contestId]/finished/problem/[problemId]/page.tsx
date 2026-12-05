import { EditorSkeleton } from '@/app/(client)/(code-editor)/_components/EditorSkeleton'
import { FinishedNoticePanel } from '@/app/(client)/(code-editor)/_components/FinishedNoticePanel'
import { getStatusWithStartEnd, safeFetcher } from '@/libs/utils'
import { redirect } from 'next/navigation'

export default async function ContestFinishedPage(
  props: PageProps<'/contest/[contestId]/finished/problem/[problemId]'>
) {
  const { problemId, contestId } = await props.params
  const contest = await safeFetcher.get(`contest/${contestId}`).json<{
    startTime: string
    endTime: string
  }>()
  const status = getStatusWithStartEnd(contest.startTime, contest.endTime)

  if (status === 'upcoming') {
    redirect(`/contest/${contestId}/problem`)
  }

  if (status === 'ongoing') {
    redirect(`/contest/${contestId}/problem/${problemId}`)
  }

  return (
    <>
      <EditorSkeleton />
      <FinishedNoticePanel
        target={'contest'}
        problemId={problemId}
        contestId={contestId}
      />
    </>
  )
}
