import type { GeneratedTestcase } from './types'

// TODO: OUTPUT 생성(기준 Solution 실행) API 연동 후 이 파일을 실제 API로 교체
const MOCK_SCENARIO: {
  generationOutcome: 'Success' | 'Failed' | 'Empty'
} = {
  generationOutcome: 'Success'
}

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

export const mockGenerateOutput = async (
  input: GeneratedTestcase,
  onRunning: () => void
): Promise<GeneratedTestcase> => {
  await wait(800)
  onRunning()
  await wait(1500)

  if (MOCK_SCENARIO.generationOutcome === 'Failed') {
    throw new Error('solution exited with non-zero status (exit code 1)')
  }
  const isEmpty = MOCK_SCENARIO.generationOutcome === 'Empty'
  return {
    preview: isEmpty
      ? ''
      : input.preview
          .split('\n')
          .map((line) => line.split(' ').reduce((sum, n) => sum + Number(n), 0))
          .join('\n'),
    testCaseCount: isEmpty ? 0 : input.testCaseCount,
    generatedAt: new Date().toISOString()
  }
}
