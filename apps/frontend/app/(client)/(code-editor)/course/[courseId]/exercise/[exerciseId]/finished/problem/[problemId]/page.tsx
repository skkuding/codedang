import { EditorSkeleton } from '@/app/(client)/(code-editor)/_components/EditorSkeleton'
import { FinishedNoticePanel } from '@/app/(client)/(code-editor)/_components/FinishedNoticePanel'

export default async function ExerciseFinishedPage(
  props: PageProps<'/course/[courseId]/exercise/[exerciseId]/finished/problem/[problemId]'>
) {
  const { problemId, exerciseId, courseId } = await props.params

  return (
    <>
      <EditorSkeleton />
      <FinishedNoticePanel
        target={'exercise'}
        problemId={problemId}
        assignmentId={exerciseId}
        courseId={courseId}
      />
    </>
  )
}
