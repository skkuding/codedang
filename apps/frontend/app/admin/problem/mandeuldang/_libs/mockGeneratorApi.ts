import type { GeneratedTestcase, UploadedFile } from './types'

// TODO: Generator / INPUT 생성 API 연동 후 이 파일을 실제 API로 교체
const MOCK_SCENARIO: {
  uploadFails: boolean
  generationOutcome: 'Success' | 'Failed' | 'Empty'
} = {
  uploadFails: false,
  generationOutcome: 'Success'
}

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

export const mockUploadGenerator = async (
  file: File
): Promise<UploadedFile> => {
  await wait(500)
  if (MOCK_SCENARIO.uploadFails) {
    throw new Error('Generator 파일을 업로드하지 못했습니다.')
  }
  return {
    name: file.name,
    size: file.size,
    createdAt: new Date().toISOString()
  }
}

// 각 줄은 `a b` 형식이며, mock OUTPUT은 각 줄의 a + b를 출력
export const mockGenerateInput = async (
  testCaseCount: number,
  onRunning: () => void
): Promise<GeneratedTestcase> => {
  await wait(800)
  onRunning()
  await wait(1500)

  if (MOCK_SCENARIO.generationOutcome === 'Failed') {
    throw new Error('generator exited with non-zero status (exit code 1)')
  }
  const count = MOCK_SCENARIO.generationOutcome === 'Empty' ? 0 : testCaseCount
  return {
    preview: Array.from(
      { length: count },
      (_, i) => `${(i * 37 + 1) % 1000} ${(i * 91 + 7) % 1000}`
    ).join('\n'),
    testCaseCount: count,
    generatedAt: new Date().toISOString()
  }
}
