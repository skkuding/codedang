import { DataTableColumnHeader } from '@/app/admin/_components/table/DataTableColumnHeader'
import { Button } from '@/components/shadcn/button'
import { Checkbox } from '@/components/shadcn/checkbox'
import { cn } from '@/libs/utils'
import ArrowRight from '@/public/icons/arrow-right-narrow.svg'
import type { ColumnDef } from '@tanstack/react-table'
import { toast } from 'sonner'

export interface DataTableCourse {
  id: number
  type: 'master' | 'section' | 'course'
  title: string
  code: string
  classNum: number | null
  semester: string
  studentCount: number | null
  isProfessor?: boolean
  sections?: DataTableCourse[]
}

export const columns: ColumnDef<DataTableCourse>[] = [
  {
    id: 'select',
    header: ({ table }) => (
      <Checkbox
        onClick={(e) => e.stopPropagation()}
        checked={table.getIsAllPageRowsSelected()}
        onCheckedChange={(value) =>
          table.toggleAllPageRowsSelected(Boolean(value))
        }
        aria-label="Select all"
        className="translate-y-[2px]"
      />
    ),
    cell: ({ row }) => (
      <Checkbox
        onClick={(e) => e.stopPropagation()}
        checked={row.getIsSelected()}
        onCheckedChange={(value) => {
          if (row.original.type === 'master' && !row.original.isProfessor) {
            toast.error('Blueprint의 수정/삭제는 교수만 가능합니다')
          }
          row.toggleSelected(Boolean(value))
          if (row.original.type === 'master' && value) {
            row.toggleExpanded(true)
          }
        }}
        aria-label="Select row"
        className="translate-y-[2px] bg-transparent"
      />
    ),
    enableSorting: false,
    enableHiding: false
  },
  {
    accessorKey: 'code',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Code" />
    ),
    cell: ({ row }) => (
      <div className="text-body2_m_14 flex items-center justify-start gap-[32px]">
        <div className="flex size-4 shrink-0 items-center justify-start">
          {row.getCanExpand() && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0 rounded-full text-inherit hover:bg-neutral-200/60"
              onClick={(e) => {
                e.stopPropagation()
                row.toggleExpanded()
              }}
              aria-label={row.getIsExpanded() ? 'Collapse' : 'Expand'}
            >
              <ArrowRight
                className={cn('size-5', row.getIsExpanded() && 'rotate-90')}
              />
            </Button>
          )}
        </div>

        {row.original.code}
      </div>
    )
  },
  {
    accessorKey: 'classNum',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Section" />
    ),
    cell: ({ row }) =>
      row.original.type === 'master' ? (
        <div className="bg-primary rounded-full px-4 py-[6px] text-white">
          Master
        </div>
      ) : (
        (row.original.classNum ?? '-')
      ),
    enableSorting: false
  },
  {
    accessorKey: 'semester',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Semester" />
    ),
    cell: ({ row }) => {
      const yearSeason = row.original.semester
      return (
        <div
          className={cn(
            'border-primary text-primary flex h-[30px] w-[116px] items-center justify-center rounded-full border'
          )}
        >
          <p className="text-body2_m_14">{yearSeason}</p>
        </div>
      )
    },
    filterFn: (row, columnId, filterValues: string[]) => {
      return filterValues.includes(row.getValue(columnId))
    }
  },
  {
    accessorKey: 'title',
    header: ({ column }) => (
      <DataTableColumnHeader
        column={column}
        title="Title"
        className="w-[300px]"
      />
    ),
    cell: ({ row }) => (
      <div className="flex w-full justify-center">{row.original.title}</div>
    ),
    enableSorting: false
  },
  {
    accessorKey: 'studentCount',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Members" />
    ),
    cell: ({ row }) => row.original.studentCount ?? '-',
    enableSorting: false
  }
]
