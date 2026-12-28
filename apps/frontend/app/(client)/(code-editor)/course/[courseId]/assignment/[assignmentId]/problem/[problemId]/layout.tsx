import { EditorLayout } from '@/app/(client)/(code-editor)/_components/EditorLayout'

export default async function layout(
  props: LayoutProps<'/course/[courseId]/assignment/[assignmentId]/problem/[problemId]'>
) {
  const { children } = props
  const { problemId, assignmentId, courseId } = await props.params

  return (
    <EditorLayout
      problemId={Number(problemId)}
      assignmentId={Number(assignmentId)}
      courseId={Number(courseId)}
    >
      {children}
    </EditorLayout>
  )
}
