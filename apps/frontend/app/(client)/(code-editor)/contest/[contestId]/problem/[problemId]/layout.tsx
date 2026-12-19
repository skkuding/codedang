import { EditorLayout } from '@/app/(client)/(code-editor)/_components/EditorLayout'

export default async function layout(
  props: LayoutProps<'/contest/[contestId]/problem/[problemId]'>
) {
  const { children } = props
  const { problemId, contestId } = await props.params

  return (
    <EditorLayout problemId={Number(problemId)} contestId={Number(contestId)}>
      {children}
    </EditorLayout>
  )
}
