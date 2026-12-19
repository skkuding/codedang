'use client'

import { cn } from '@/libs/utils'
import ArrowRightNarrowIcon from '@/public/icons/arrow-right-narrow.svg'
import { mockGenerateInput } from '../_libs/mockGeneratorApi'
import { mockGenerateOutput } from '../_libs/mockOutputApi'
import { mockRunValidation } from '../_libs/mockVerificationApi'
import { useTestcaseGeneration } from '../_libs/useTestcaseGeneration'
import { useVerification } from '../_libs/useVerification'
import { GeneratorPage } from './GeneratorPage'
import { OutputCasePage } from './OutputCasePage'
import { ValidatorPage } from './ValidatorPage'

const SUB_TAB_INFO = [
  { label: 'Generator', text: 'INPUT 생성' },
  { label: 'Validator', text: 'INPUT 검증' },
  { label: 'Output', text: 'OUTPUT 생성' }
] as const

interface InputCasePageProps {
  subTab: string
  setSubTab: (subTab: string) => void
}

export function InputCasePage({ subTab, setSubTab }: InputCasePageProps) {
  const inputGeneration = useTestcaseGeneration(mockGenerateInput)
  const validation = useVerification(mockRunValidation)
  const outputGeneration = useTestcaseGeneration(mockGenerateOutput)

  const resetInputDependents = () => {
    validation.reset()
    outputGeneration.reset()
  }

  const nextSubTab =
    SUB_TAB_INFO[SUB_TAB_INFO.findIndex(({ label }) => label === subTab) + 1]

  return (
    <div className="flex flex-col gap-5">
      <div className="border-line-neutral flex items-center justify-between gap-3 rounded-[12px] border bg-white px-6 py-5 shadow-[0_4px_20px_0_rgba(53,78,116,0.10)]">
        <div className="flex gap-7">
          {SUB_TAB_INFO.map(({ label, text }) => (
            <button
              key={label}
              type="button"
              onClick={() => setSubTab(label)}
              className={cn(
                'text-sub3_sb_16 transition-colors',
                subTab === label
                  ? 'text-primary-strong'
                  : 'text-color-cool-neutral-40'
              )}
            >
              {text}
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={!nextSubTab}
          onClick={() => nextSubTab && setSubTab(nextSubTab.label)}
          className="text-sub3_sb_16 text-color-cool-neutral-20 disabled:text-color-cool-neutral-60 flex items-center gap-[2px]"
        >
          다음 단계로
          <ArrowRightNarrowIcon className="size-5" />
        </button>
      </div>

      <div className={cn({ hidden: subTab !== 'Generator' })}>
        <GeneratorPage
          generation={inputGeneration}
          onGenerate={(testCaseCount) =>
            inputGeneration.generate(testCaseCount, resetInputDependents)
          }
          onReset={() => {
            inputGeneration.reset()
            resetInputDependents()
          }}
          isOtherRunning={
            validation.isVerifying || outputGeneration.isGenerating
          }
        />
      </div>
      <div className={cn({ hidden: subTab !== 'Validator' })}>
        <ValidatorPage
          validation={validation}
          hasGeneratedInput={inputGeneration.generatedTestcase !== null}
          isOtherRunning={
            inputGeneration.isGenerating || outputGeneration.isGenerating
          }
        />
      </div>
      <div className={cn({ hidden: subTab !== 'Output' })}>
        <OutputCasePage
          generation={outputGeneration}
          generatedInput={inputGeneration.generatedTestcase}
          isOtherRunning={
            inputGeneration.isGenerating || validation.isVerifying
          }
        />
      </div>
    </div>
  )
}
