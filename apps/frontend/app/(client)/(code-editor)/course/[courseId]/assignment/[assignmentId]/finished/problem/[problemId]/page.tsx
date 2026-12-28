import { EditorSkeleton } from '@/app/(client)/(code-editor)/_components/EditorSkeleton'
import { FinishedNoticePanel } from '@/app/(client)/(code-editor)/_components/FinishedNoticePanel'

export default async function AssignmentFinishedPage(
  props: PageProps<'/course/[courseId]/assignment/[assignmentId]/finished/problem/[problemId]'>
) {
  const { problemId, assignmentId, courseId } = await props.params

  return (
    <>
      <EditorSkeleton />
      <FinishedNoticePanel
        target={'assignment'}
        problemId={problemId}
        assignmentId={assignmentId}
        courseId={courseId}
      />
    </>
  )
}
