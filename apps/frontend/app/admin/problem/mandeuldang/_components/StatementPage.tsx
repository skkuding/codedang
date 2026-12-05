'use client'

import { TextEditor } from '@/app/admin/_components/TextEditor'
import { Button } from '@/components/shadcn/button'
import { Input } from '@/components/shadcn/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/shadcn/select'
import PlusLineIcon from '@/public/icons/plus-line.svg'
import { useRef, useState, type ReactNode } from 'react'

interface StatementCardProps {
  title: string
  description: string
  children: ReactNode
  showAddButton?: boolean
}

interface MarkDownInputProps {
  label: string
  placeholder: string
}

interface LimitSelectProps {
  id: string
  label: string
  options: readonly number[]
  defaultValue: string
}

function StatementFieldCard({
  title,
  description,
  children,
  showAddButton = false
}: StatementCardProps) {
  return (
    <div className="flex flex-col gap-5 rounded-2xl bg-white px-6 py-7">
      <div className="flex justify-between">
        <div className="flex flex-col gap-1">
          <span className="text-head5_sb_24">{title}</span>
          <span className="text-body1_m_16 text-color-cool-neutral-40">
            {description}
          </span>
        </div>
        {showAddButton && (
          <Button size="middle" variant="lined" className="flex gap-1">
            <PlusLineIcon className="text-primary size-4" />
            <span>추가하기</span>
          </Button>
        )}
      </div>
      {children}
    </div>
  )
}

function MarkDownInput({ label, placeholder }: MarkDownInputProps) {
  return (
    <div className="flex flex-1 flex-col gap-2">
      <span className="text-sub3_sb_16 text-color-cool-neutral-30">
        {label}
      </span>
      <TextEditor
        placeholder={placeholder}
        onChange={() => {}}
        defaultValue={''}
      />
    </div>
  )
}

function LimitSelect({ id, label, options, defaultValue }: LimitSelectProps) {
  const [value, setValue] = useState(defaultValue)
  const [customValue, setCustomValue] = useState('')
  const customInputRef = useRef<HTMLInputElement>(null)
  const fieldRef = useRef<HTMLDivElement>(null)
  const [menuWidth, setMenuWidth] = useState<number>()

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-[6px]">
      <label htmlFor={id} className="text-sub3_sb_16 text-color-neutral-15">
        {label}
      </label>
      <Select
        value={value}
        onValueChange={setValue}
        onOpenChange={(open) => {
          if (open) {
            setMenuWidth(fieldRef.current?.offsetWidth)
          }
        }}
      >
        <div ref={fieldRef} className="relative">
          {value === 'custom' ? (
            <>
              <Input
                ref={customInputRef}
                id={id}
                type="number"
                min={1}
                step={1}
                value={customValue}
                onChange={(event) => setCustomValue(event.target.value)}
                placeholder="직접 입력해주세요"
                className="text-body1_m_16 border-color-line text-color-cool-neutral-20 h-auto rounded-2xl bg-white py-[11px] pl-4 pr-12 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
              <SelectTrigger
                aria-label={`${label} 옵션 선택`}
                className="absolute inset-y-0 right-0 h-full w-12 justify-center rounded-r-2xl border-0 bg-transparent p-0 [&>svg]:opacity-100"
              >
                <span className="sr-only">옵션 선택</span>
              </SelectTrigger>
            </>
          ) : (
            <SelectTrigger
              id={id}
              className="text-body1_m_16 border-color-line text-color-cool-neutral-20 h-auto gap-2 rounded-2xl bg-white px-4 py-[11px] [&>svg]:shrink-0 [&>svg]:opacity-100"
            >
              <SelectValue />
            </SelectTrigger>
          )}
        </div>
        <SelectContent
          align="end"
          showScrollButtons={false}
          style={{ width: menuWidth }}
          onCloseAutoFocus={(event) => {
            if (customInputRef.current) {
              event.preventDefault()
              customInputRef.current.focus()
            }
          }}
          className="border-color-line rounded-2xl bg-white p-3"
        >
          {options.map((option) => (
            <SelectItem
              key={option}
              value={String(option)}
              className="text-body1_m_16 data-[state=checked]:text-primary"
            >
              {option}
            </SelectItem>
          ))}
          <SelectItem
            value="custom"
            className="text-body1_m_16 data-[state=checked]:text-primary"
          >
            직접 입력
          </SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}

export function StatementPage() {
  return (
    <div className="mb-14 flex flex-col gap-3">
      <StatementFieldCard
        title="기본 정보"
        description="특수 채점 방식에 대한 구체적인 설명을 기입해주세요."
      >
        <div className="flex flex-1 justify-between gap-4">
          <LimitSelect
            id="statement-time-limit"
            label="시간 제한 (ms)"
            options={[500, 1000, 2000, 3000, 5000, 10000]}
            defaultValue="3000"
          />
          <LimitSelect
            id="statement-memory-limit"
            label="메모리 제한 (MB)"
            options={[64, 128, 256, 512, 1024]}
            defaultValue="256"
          />
        </div>
      </StatementFieldCard>

      <StatementFieldCard
        title="문제 본문"
        description="특수 채점 방식에 대한 구체적인 설명을 기입해주세요. (최대 200자)"
      >
        <TextEditor
          placeholder="문제 본문을 입력해주세요."
          onChange={() => {}}
          defaultValue={''}
          maxLength={200}
        />
        <div className="jutify-start flex gap-2">
          <MarkDownInput
            label="입력"
            placeholder={
              'Input TC Preview\n───────\n1 25\n1013 7256\n102499999 3'
            }
          />
          <MarkDownInput
            label="출력"
            placeholder={
              'Output TC Preview\n───────\n1 25\n1013 7256\n102499999 3'
            }
          />
        </div>
      </StatementFieldCard>

      <StatementFieldCard
        title="예제 데이터 (Samples)"
        description="업로드 된 Generator 파일 토대로 Input 테스트케이스 생성을 실행합니다"
        showAddButton={true}
      >
        <div className="jutify-start text-color-cool-neutral-30 flex gap-2">
          <MarkDownInput
            label="입력 예제 #1"
            placeholder={
              'Input TC Preview\n───────\n1 25\n1013 7256\n102499999 3'
            }
          />
          <MarkDownInput
            label="출력 예제 #1"
            placeholder={
              'Output TC Preview\n───────\n1 25\n1013 7256\n102499999 3'
            }
          />
        </div>
      </StatementFieldCard>
    </div>
  )
}
