import { DELETE_COURSE } from '@/graphql/course/mutation'
import { useMutation } from '@apollo/client'
import { toast } from 'sonner'
import { DataTableDeleteButton } from '../../_components/table/DataTableDeleteButton'
import { useDataTable } from '../../_components/table/context'
import type { DataTableCourse } from './Columns'

interface DeleteCourseButtonProps {
  onSuccess?: () => void
}

export function DeleteCourseButton({ onSuccess }: DeleteCourseButtonProps) {
  const { table } = useDataTable<DataTableCourse>()
  const [deleteCourse] = useMutation(DELETE_COURSE)
  // const [deleteBlueprintCourse] = useMutation(DELETE_BLUEPRINT_COURSE)

  const deleteTarget = (id: number) => {
    // if (row.type === 'master') {
    //   return deleteBlueprintCourse({ variables: { blueprintId: id } })
    // }

    return deleteCourse({
      variables: {
        groupId: id
      }
    })
  }

  const getCanDelete = (selectedRows: DataTableCourse[]) => {
    const hasBlueprint = selectedRows.some(
      (row) => row.type === 'master' && (row.sections?.length ?? 0) > 0
    )

    if (hasBlueprint) {
      toast.error('하위 분반이 있는 Blueprint는 삭제할 수 없습니다.')
    }

    return Promise.resolve(!hasBlueprint)
  }

  const deleteItems = table
    .getSelectedRowModel()
    .flatRows.map(({ original }) => {
      const { title, code, type, classNum } = original
      return `${title} [${code}] - ${type === 'master' ? 'M' : classNum}`
    })

  return (
    <DataTableDeleteButton
      target="course"
      deleteTarget={deleteTarget}
      onSuccess={onSuccess}
      size="md"
      className="ml-auto"
      getCanDelete={getCanDelete}
      deleteItems={deleteItems}
    />
  )
}
