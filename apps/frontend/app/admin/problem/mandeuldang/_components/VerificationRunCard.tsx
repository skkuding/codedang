import { Button } from '@/components/shadcn/button'
import { cn, dateFormatter } from '@/libs/utils'
import BulletIcon from '@/public/icons/bullet.svg'
import CheckCircleIcon from '@/public/icons/check-circle.svg'
import DownloadIcon from '@/public/icons/download.svg'
import PaperPlaneFillIcon from '@/public/icons/paper-plane-fill.svg'
import WarningIcon from '@/public/icons/warning.svg'
import { Loader2 } from 'lucide-react'
import type { GenerationStatus, VerificationResult } from '../_libs/types'
import { SectionCard } from './SectionCard'

interface VerificationRunCardProps {
  title: string
  description: string
  disabled: boolean
  onVerify: () => void
  status: GenerationStatus
  result: VerificationResult | null
  errorMessage: string | null
  // TODO: 검증 결과 파일 다운로드 API 연동 후 SolutionPage / ValidatorPage에서 전달
  onDownload?: () => void
}

export function VerificationRunCard({
  title,
  description,
  disabled,
  onVerify,
  status,
  result,
  errorMessage,
  onDownload
}: VerificationRunCardProps) {
  const isPassed = status === 'Success' && result?.isPassed
  const isRejected = status === 'Success' && result && !result.isPassed

  const downloadButton = onDownload && (
    <Button
      type="button"
      variant="lined"
      size="middle"
      className="shrink-0 rounded-[10px]"
      onClick={onDownload}
    >
      <DownloadIcon className="text-primary-strong size-4" />
      <span className="translate-y-px">파일 다운받기</span>
    </Button>
  )

  return (
    <SectionCard
      title={title}
      description={description}
      actions={
        <Button
          type="button"
          size="middle"
          className="text-sub3_sb_16 bg-primary-strong hover:bg-primary-heavy rounded-[10px]"
          disabled={disabled}
          onClick={onVerify}
        >
          <PaperPlaneFillIcon
            className={cn(
              'size-4',
              disabled ? 'text-color-cool-neutral-60' : 'text-white'
            )}
          />
          <span className="translate-y-px">검증 실행</span>
        </Button>
      }
    >
      {(status === 'Pending' || status === 'Running') && (
        <div
          role="status"
          className="border-color-cool-neutral-90 bg-color-neutral-99 flex items-center gap-2 rounded-lg border px-4 py-3"
        >
          <Loader2 size={20} className="text-primary animate-spin" />
          <p className="text-sub4_sb_14 text-color-cool-neutral-30">
            {status === 'Pending' ? '검증 요청 중' : '검증 중'}
          </p>
        </div>
      )}
      {isPassed && result && (
        <div
          role="status"
          className="border-primary flex items-center justify-between gap-3 rounded-[12px] border-[1.4px] bg-[#EAF0FF] p-4"
        >
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex items-center gap-2">
              <CheckCircleIcon className="text-primary-strong size-5" />
              <p className="text-sub1_sb_18 text-primary-strong">테스트 통과</p>
            </div>
            <div className="text-caption1_m_13 text-color-blue-50 flex items-center pl-7">
              <p>{dateFormatter(result.verifiedAt, 'YYYY. MM. DD HH:mm')}</p>
              <BulletIcon className="size-5" />
              <p>자세한 내용은 파일을 다운로드하여 확인하세요</p>
            </div>
          </div>
          {downloadButton}
        </div>
      )}
      {(isRejected || status === 'Failed') && (
        <div
          role="alert"
          className="border-flowkit-red flex items-center justify-between gap-3 rounded-[12px] border-[1.4px] bg-[#FFEBEB] p-4"
        >
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex items-center gap-2">
              <WarningIcon className="text-flowkit-red size-5" />
              <p className="text-sub1_sb_18 text-flowkit-red">
                {isRejected
                  ? '조건을 벗어난 입력값이 있습니다.'
                  : '검증 실행 중 오류가 발생했습니다.'}
              </p>
            </div>
            {isRejected && result ? (
              <div className="text-caption1_m_13 text-flowkit-red flex items-center pl-7">
                <p>{dateFormatter(result.verifiedAt, 'YYYY. MM. DD HH:mm')}</p>
                <BulletIcon className="size-5" />
                <p>자세한 내용은 파일을 다운로드하여 확인하세요</p>
              </div>
            ) : (
              errorMessage && (
                <pre className="text-caption1_m_13 text-flowkit-red/70 pl-7">
                  {errorMessage}
                </pre>
              )
            )}
          </div>
          {downloadButton}
        </div>
      )}
    </SectionCard>
  )
}
