'use client'

import { Button } from '@/components/shadcn/button'
import TrashcanIcon from '@/public/icons/trashcan.svg'
import { useApolloClient } from '@apollo/client'
import { useMutation } from '@tanstack/react-query'
import { useMandeuldangPermission } from '../_libs/useMandeuldangPermission'
import { useMandeuldangProblemFiles } from '../_libs/useMandeuldangProblemFiles'
import { useVerification } from '../_libs/useVerification'
import {
  deleteValidator,
  runValidation,
  uploadValidator
} from '../_libs/verificationApi'
import { FileInfoCard } from './FileInfoCard'
import { FileUploadButton } from './FileUploadButton'
import { SectionCard } from './SectionCard'
import { VerificationRunCard } from './VerificationRunCard'

export function ValidatorPage() {
  const client = useApolloClient()
  const { problemId, role, validatorFile } = useMandeuldangProblemFiles()
  const { canManageValidator } = useMandeuldangPermission(role)

  const validation = useVerification((onRunning) =>
    runValidation(client, problemId, onRunning)
  )
  const upload = useMutation({
    mutationFn: (file: File) => uploadValidator(client, problemId, file),
    onSuccess: validation.reset
  })
  const remove = useMutation({
    mutationFn: () => deleteValidator(client, problemId),
    onSuccess: validation.reset
  })
  const fileError = upload.error ?? remove.error

  const canModify =
    canManageValidator &&
    !validation.isVerifying &&
    !upload.isPending &&
    !remove.isPending

  return (
    <div className="flex flex-col gap-5">
      <SectionCard
        title="Validator 업로드"
        description="생성된 Input을 검증하는 파일 및 스크립트를 업로드하세요 (최대 한 개의 파일 업로드 가능)"
        headerClassName="gap-[6px]"
        actions={
          <FileUploadButton
            disabled={!canModify || validatorFile !== null}
            onSelect={(file) => {
              remove.reset()
              upload.mutate(file)
            }}
          />
        }
      >
        {validatorFile && (
          <FileInfoCard
            file={validatorFile}
            action={
              <Button
                type="button"
                variant="outline"
                className="border-color-cool-neutral-80 bg-color-cool-neutral-99 h-auto shrink-0 rounded-[8px] px-4 py-3"
                aria-label="Validator 삭제"
                disabled={!canModify}
                onClick={() => {
                  upload.reset()
                  remove.mutate()
                }}
              >
                <TrashcanIcon className="text-color-cool-neutral-60 size-5" />
              </Button>
            }
          />
        )}
        {fileError && (
          <p role="alert" className="text-error text-body2_m_14">
            {fileError.message}
          </p>
        )}
      </SectionCard>

      <VerificationRunCard
        title="Input 검증 실행"
        description="업로드 된 Validator 파일 토대로 Input 테스트케이스 검증을 실행합니다"
        disabled={!canModify || validatorFile === null}
        onVerify={validation.verify}
        status={validation.status}
        result={validation.result}
        errorMessage={validation.errorMessage}
      />
    </div>
  )
}
