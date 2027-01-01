'use client'

import { Button } from '@/components/shadcn/button'
import { cn } from '@/libs/utils'
import DownloadIcon from '@/public/icons/download.svg'
import InfoIcon from '@/public/icons/info.svg'
import TrashcanIcon from '@/public/icons/trashcan.svg'
import { useMutation } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { downloadBlob } from '../_libs/downloadBlob'
import { mockUploadSolution } from '../_libs/mockVerificationApi'
import type { MandeuldangRole } from '../_libs/permissions'
import type { GeneratedTestcase, UploadedFile } from '../_libs/types'
import { useMandeuldangPermission } from '../_libs/useMandeuldangPermission'
import type { useTestcaseGeneration } from '../_libs/useTestcaseGeneration'
import { FileInfoCard } from './FileInfoCard'
import { FileUploadButton } from './FileUploadButton'
import { GenerationResultCard } from './GenerationResultCard'
import { GenerationRunCard } from './GenerationRunCard'
import { MandeuldangRoleSwitchButton } from './MandeuldangRoleSwitchButton'
import { SectionCard } from './SectionCard'

// TODO: 솔루션 검증 기능 유지 여부 확정 후 주석 처리된 코드 복원 또는 삭제
// import { mockRunSolutionVerification } from '../_libs/mockVerificationApi'
// import { useVerification } from '../_libs/useVerification'
// import { VerificationRunCard } from './VerificationRunCard'

const getOutputGuideMessage = (hasInput: boolean, hasSolution: boolean) => {
  if (!hasInput) {
    return 'OUTPUT을 생성하려면 INPUT을 먼저 생성해 주세요.'
  }
  if (!hasSolution) {
    return 'OUTPUT을 생성하려면 솔루션을 먼저 업로드해 주세요.'
  }
  return null
}

interface OutputCasePageProps {
  generation: ReturnType<typeof useTestcaseGeneration<GeneratedTestcase>>
  generatedInput: GeneratedTestcase | null
  isOtherRunning: boolean
}

export function OutputCasePage({
  generation,
  generatedInput,
  isOtherRunning
}: OutputCasePageProps) {
  // TODO: 백엔드에서 role을 받아오면 임시 role state와 전환 버튼 제거
  const [role, setRole] = useState<MandeuldangRole | null>('Owner')
  const { canUploadSolution, canCreateOutput } = useMandeuldangPermission(role)

  const { generatedTestcase: generatedOutput } = generation
  // TODO: workflow 연동 후 INPUT / OUTPUT testcase count 일치 여부 검증

  // const verification = useVerification(mockRunSolutionVerification)

  const [solutionFile, setSolutionFile] = useState<UploadedFile | null>(null)
  const upload = useMutation({
    mutationFn: mockUploadSolution,
    onSuccess: (file) => {
      setSolutionFile(file)
      generation.reset()
    }
  })

  const canModifySolution =
    canUploadSolution && !upload.isPending && !generation.isGenerating
  const canModifyOutput = canCreateOutput && !generation.isGenerating
  // TODO: Validator 검증 성공을 OUTPUT 생성 필수 조건으로 둘지 백엔드 확인 후 결정
  const canGenerateOutput =
    canModifyOutput &&
    !upload.isPending &&
    !isOtherRunning &&
    solutionFile !== null &&
    generatedInput !== null

  // TODO: 솔루션 삭제 API 연동
  const handleSolutionDelete = () => {
    setSolutionFile(null)
    generation.reset()
  }

  // TODO: OUTPUT 생성 API 연동 후 응답의 파일 메타데이터로 교체
  const outputFile = useMemo<UploadedFile | null>(
    () =>
      generatedOutput && {
        name: 'Output Testcases',
        size: new Blob([generatedOutput.preview]).size,
        createdAt: generatedOutput.generatedAt
      },
    [generatedOutput]
  )

  // TODO: OUTPUT testcase 삭제 API 연동
  const handleGeneratedOutputDelete = () => {
    generation.reset()
  }

  // TODO: OUTPUT testcase download API 연동 후 교체
  const handleGeneratedOutputDownload = () => {
    if (generatedOutput) {
      downloadBlob(
        new Blob([generatedOutput.preview], { type: 'text/plain' }),
        'output-testcases.txt'
      )
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div>
        <MandeuldangRoleSwitchButton role={role} setRole={setRole} />
      </div>

      <SectionCard
        title="솔루션 업로드"
        description="Output 테스트케이스를 생성할 솔루션(정답 코드)을 업로드하세요"
        headerClassName="gap-[6px]"
        actions={
          <FileUploadButton
            disabled={!canModifySolution || solutionFile !== null}
            onSelect={upload.mutate}
          />
        }
      >
        {solutionFile ? (
          <FileInfoCard
            file={solutionFile}
            action={
              <Button
                type="button"
                variant="outline"
                className="border-color-cool-neutral-80 bg-color-cool-neutral-99 h-auto shrink-0 rounded-[8px] px-4 py-3"
                aria-label="솔루션 삭제"
                disabled={!canModifySolution}
                onClick={handleSolutionDelete}
              >
                <TrashcanIcon className="text-color-cool-neutral-60 size-5" />
              </Button>
            }
          />
        ) : (
          <div className="bg-color-neutral-99 flex flex-col items-center gap-3 rounded-[12px] py-16">
            <InfoIcon className="text-color-cool-neutral-60 size-6" />
            <p className="text-body1_m_16 text-color-cool-neutral-40 text-center">
              아직 솔루션이 업로드 되지 않았습니다.
              <br />
              배포/Ready 상태 전환을 위해 솔루션 파일 업로드가 필수입니다.
            </p>
          </div>
        )}
        {upload.error && (
          <p role="alert" className="text-error text-body2_m_14">
            {upload.error.message}
          </p>
        )}
      </SectionCard>

      <GenerationRunCard
        target="Output"
        sourceName="Solution"
        buttonText="Output 생성"
        disabled={!canGenerateOutput}
        onGenerate={() => generatedInput && generation.generate(generatedInput)}
        status={generation.status}
        generatedTestcase={generatedOutput}
        errorMessage={generation.errorMessage}
        guideMessage={getOutputGuideMessage(
          generatedInput !== null,
          solutionFile !== null
        )}
      />

      {generatedOutput && (
        <GenerationResultCard
          target="Output"
          preview={generatedOutput.preview}
          actions={
            <Button
              type="button"
              variant="lined"
              size="middle"
              className="rounded-[10px]"
              disabled={!canModifyOutput}
              onClick={handleGeneratedOutputDelete}
            >
              <TrashcanIcon
                className={cn(
                  'size-5',
                  canModifyOutput ? 'text-primary-strong' : 'text-primary-light'
                )}
              />
              <span className="translate-y-px">Output 삭제</span>
            </Button>
          }
        >
          {outputFile && (
            <FileInfoCard
              file={outputFile}
              action={
                <Button
                  type="button"
                  variant="lined"
                  size="middle"
                  className="shrink-0 rounded-[10px]"
                  onClick={handleGeneratedOutputDownload}
                >
                  <DownloadIcon className="text-primary-strong size-4" />
                  <span className="translate-y-px">파일 다운받기</span>
                </Button>
              }
            />
          )}
        </GenerationResultCard>
      )}

      {/* <VerificationRunCard
        title="솔루션 검증 실행"
        description="업로드 된 Validator 파일 토대로 Input 테스트케이스 검증을 실행합니다"
        disabled={!canModifySolution || solutionFile === null}
        onVerify={verification.verify}
        status={verification.status}
        result={verification.result}
        errorMessage={verification.errorMessage}
      /> */}
    </div>
  )
}
