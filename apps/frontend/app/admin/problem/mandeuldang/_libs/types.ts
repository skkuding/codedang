export type TestcaseTarget = 'Input' | 'Output'

export type GenerationStatus =
  | 'Idle'
  | 'Pending'
  | 'Running'
  | 'Success'
  | 'Failed'

export interface UploadedFile {
  name: string
  // 서버에서 불러온 파일은 크기 정보가 없음
  size?: number
  createdAt: string
}

export interface GeneratedTestcase {
  preview: string
  testCaseCount: number
  generatedAt: string
}

export interface VerificationResult {
  isPassed: boolean
  verifiedAt: string
}
