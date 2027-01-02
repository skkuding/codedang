'use client'

import { FetchErrorFallback } from '@/components/FetchErrorFallback'
import { cn } from '@/libs/utils'
import CheckIcon from '@/public/icons/check-circle.svg'
import FileIcon from '@/public/icons/file.svg'
import ListBoxIcon from '@/public/icons/list-box.svg'
import PeopleIcon from '@/public/icons/people.svg'
import UploadIcon from '@/public/icons/upload.svg'
import { ErrorBoundary, Suspense } from '@suspensive/react'
import { useState } from 'react'
import { CollaborationPage } from './CollaborationPage'
import { InputCasePage } from './InputCasePage'
import { ProblemCreateContentSkeleton } from './ProblemCreateSkeletons'
import { StatementPage } from './StatementPage'
import { UploadButton } from './UploadButton'

const STEP_INFO = [
  { label: 'Statement', text: '문제 본문', Component: StatementPage },
  { label: 'Tests', text: '테스트케이스 관리', Component: InputCasePage },
  { label: 'Collaboration', text: '협업자 초대', Component: CollaborationPage }
] as const

const CHECKLIST_INFO = [
  {
    Icon: FileIcon,
    step: 'Statement',
    text: '문제 본문',
    subText: '문제의 세부 설명 작성'
  },
  {
    Icon: ListBoxIcon,
    step: 'Tests',
    subTab: 'Generator',
    text: '테스트케이스 관리',
    subText: 'Input · Output 생성 및 Input 검증'
  },
  {
    Icon: UploadIcon,
    step: 'Tests',
    subTab: 'Output',
    text: '솔루션 업로드',
    subText: '솔루션(정답 코드) 업로드'
  },
  {
    Icon: PeopleIcon,
    step: 'Collaboration',
    text: '협업자 초대',
    subText: '협업자 초대 및 요청 승인'
  }
]

const getStepIdx = (step: string) =>
  STEP_INFO.findIndex(({ label }) => label === step)

const uploadTargetTexts = [
  'meta.json// 제한시간, 메모리, 권한',
  'statement.md// 문제 본문',
  'solution.cpp// 솔루션',
  'testcase.zip// 테스트 케이스'
]

export function ProblemCreateContainer() {
  const [step, setStep] = useState('Statement')
  const [subTab, setSubTab] = useState('Generator')
  const currentStepIdx = getStepIdx(step)

  return (
    <div className="flex w-full min-w-[1160px] max-w-[1440px] flex-col gap-12 px-10">
      <div className="flex h-24 flex-col items-start justify-start gap-4 self-stretch">
        <p className="text-head1_b_40">PROBLEM CREATE</p>

        <div className="flex items-center gap-3 whitespace-nowrap">
          {STEP_INFO.map(({ label, text }, idx) => {
            const curStep = step === label

            return (
              <div key={label} className="flex items-center gap-3">
                <button
                  type="button"
                  className="flex items-center gap-2"
                  onClick={() => setStep(label)}
                >
                  <div
                    className={cn(
                      'flex size-6 items-center justify-center rounded-full',
                      {
                        'bg-primary': curStep,
                        'bg-color-cool-neutral-60': !curStep
                      }
                    )}
                  >
                    <p className="text-sub4_sb_14 text-color-common-100">
                      {idx + 1}
                    </p>
                  </div>
                  {
                    // Todo: p태그 글꼴이 없어서 결정되면 변경
                  }
                  <p
                    className={cn(
                      'font-["Pretendard"] text-lg font-medium leading-6',
                      {
                        'text-primary': curStep,
                        'text-color-cool-neutral-30': !curStep
                      }
                    )}
                  >
                    {text}
                  </p>
                </button>
                {idx < STEP_INFO.length - 1 && (
                  <div className="bg-color-cool-neutral-60 h-0.5 w-4" />
                )}
              </div>
            )
          })}
        </div>
      </div>
      <div className="flex items-start gap-5 self-stretch">
        <div className="min-w-[760px] flex-1">
          {STEP_INFO.map(({ label, Component }) => (
            <div
              key={label}
              className={cn('w-full', { hidden: step !== label })}
            >
              <ErrorBoundary fallback={FetchErrorFallback}>
                <Suspense fallback={<ProblemCreateContentSkeleton />}>
                  {label === 'Tests' ? (
                    <InputCasePage subTab={subTab} setSubTab={setSubTab} />
                  ) : (
                    <Component />
                  )}
                </Suspense>
              </ErrorBoundary>
            </div>
          ))}
        </div>

        <div className="border-line-neutral flex w-72 shrink-0 flex-col items-start gap-7 rounded-xl border bg-white px-5 py-6 shadow-[0_4px_20px_0_rgba(53,78,116,0.10)]">
          <div className="flex flex-col gap-6 self-stretch">
            <p className="text-head5_sb_24">발행 체크리스트</p>

            <div className="flex flex-col gap-6 self-stretch">
              {CHECKLIST_INFO.map(
                ({
                  Icon,
                  step: targetStep,
                  subTab: targetSubTab,
                  text,
                  subText
                }) => {
                  // TODO: API 연동 후 실제 완료 조건으로 교체
                  const isDone = getStepIdx(targetStep) < currentStepIdx

                  return (
                    <button
                      key={text}
                      type="button"
                      className="flex w-full items-center justify-between gap-3 text-left"
                      onClick={() => {
                        setStep(targetStep)
                        if (targetSubTab) {
                          setSubTab(targetSubTab)
                        }
                      }}
                    >
                      <div className="flex items-start gap-2.5">
                        <div className="grid size-6 shrink-0 place-items-center">
                          <Icon
                            height={24}
                            width={24}
                            className={cn({
                              'text-color-common-0': isDone,
                              'text-color-cool-neutral-50': !isDone
                            })}
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <p
                            className={cn('text-sub3_sb_16', {
                              'text-color-common-0': isDone,
                              'text-color-cool-neutral-50': !isDone
                            })}
                          >
                            {text}
                          </p>
                          <p
                            className={cn('text-caption3_r_13', {
                              'text-color-cool-neutral-40': isDone,
                              'text-color-cool-neutral-60': !isDone
                            })}
                          >
                            {subText}
                          </p>
                        </div>
                      </div>
                      <CheckIcon
                        width={24}
                        height={24}
                        className={cn(
                          'grid size-6 shrink-0 place-items-center rounded-full',
                          {
                            'text-primary-strong': isDone,
                            'text-color-cool-neutral-80': !isDone
                          }
                        )}
                      />
                    </button>
                  )
                }
              )}
            </div>
          </div>

          {/* TODO: 체크리스트 완료 조건 연동 후 발행 버튼 활성화 조건 적용 */}
          <UploadButton
            disabled={false}
            upload_target_texts={uploadTargetTexts}
          />
        </div>
      </div>
    </div>
  )
}
