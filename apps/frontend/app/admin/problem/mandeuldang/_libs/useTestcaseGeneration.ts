import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import type { GeneratedTestcase, GenerationStatus } from './types'

const GENERATION_STATUS = {
  idle: 'Idle',
  pending: 'Pending',
  success: 'Success',
  error: 'Failed'
} as const

export function useTestcaseGeneration<TVariables>(
  requestGeneration: (
    variables: TVariables,
    onRunning: () => void
  ) => Promise<GeneratedTestcase>
) {
  const [isRunning, setIsRunning] = useState(false)
  const [generatedTestcase, setGeneratedTestcase] =
    useState<GeneratedTestcase | null>(null)
  const { mutate, reset, status, error } = useMutation({
    onMutate: () => setIsRunning(false),
    mutationFn: async (variables: TVariables) => {
      const result = await requestGeneration(variables, () =>
        setIsRunning(true)
      )
      if (result.testCaseCount === 0) {
        throw new Error('생성된 테스트케이스가 없습니다.')
      }
      return result
    }
  })

  const generationStatus: GenerationStatus =
    status === 'pending' && isRunning ? 'Running' : GENERATION_STATUS[status]

  const generate = (variables: TVariables, onSuccess?: () => void) =>
    mutate(variables, {
      onSuccess: (result) => {
        setGeneratedTestcase(result)
        onSuccess?.()
      }
    })

  return {
    status: generationStatus,
    generatedTestcase,
    errorMessage: error?.message ?? null,
    isGenerating: status === 'pending',
    generate,
    reset: () => {
      reset()
      setGeneratedTestcase(null)
    }
  }
}
