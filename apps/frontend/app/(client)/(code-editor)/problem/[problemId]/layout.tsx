import { EditorLayout } from '@/app/(client)/(code-editor)/_components/EditorLayout'

export default async function layout(
  props: LayoutProps<'/problem/[problemId]'>
) {
  const { children } = props
  const { problemId } = await props.params

  return <EditorLayout problemId={Number(problemId)}>{children}</EditorLayout>
}
