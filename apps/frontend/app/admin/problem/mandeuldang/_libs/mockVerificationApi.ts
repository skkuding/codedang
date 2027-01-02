import type { VerificationResult } from './types'

// TODO: 솔루션 검증 API 연동 후 이 파일 삭제
const MOCK_SCENARIO: {
  verificationOutcome: 'Passed' | 'Failed' | 'Error'
} = {
  verificationOutcome: 'Passed'
}

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

export const mockRunSolutionVerification = async (
  onRunning: () => void
): Promise<VerificationResult> => {
  await wait(800)
  onRunning()
  await wait(1500)

  if (MOCK_SCENARIO.verificationOutcome === 'Error') {
    throw new Error('process exited with non-zero status (exit code 1)')
  }
  return {
    isPassed: MOCK_SCENARIO.verificationOutcome === 'Passed',
    verifiedAt: new Date().toISOString()
  }
}
