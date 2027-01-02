import { GET_MANDEULDANG_PROBLEM_FILES } from '@/graphql/mandeuldang/queries'
import { skipToken, useSuspenseQuery } from '@apollo/client'
import { ToolType } from '@generated/graphql'
import { useSearchParams } from 'next/navigation'
import type { UploadedFile } from './types'

const toUploadedFile = (
  file: { fileName: string; updateTime: string } | null | undefined
): UploadedFile | null =>
  file ? { name: file.fileName, createdAt: file.updateTime } : null

/**
 * URL의 problemId로 내 역할과 업로드된 파일 정보를 조회합니다.
 * problemId가 없으면(아직 저장되지 않은 새 문제) 조회하지 않습니다.
 */
export function useMandeuldangProblemFiles() {
  const problemId = Number(useSearchParams().get('problemId'))

  const { data } = useSuspenseQuery(
    GET_MANDEULDANG_PROBLEM_FILES,
    problemId ? { variables: { id: problemId } } : skipToken
  )
  const problem = data?.getMandeuldangProblem

  return {
    problemId,
    role: problem?.myRole ?? null,
    solutionFile: toUploadedFile(problem?.mandeuldangSolution),
    validatorFile: toUploadedFile(
      problem?.mandeuldangTools?.find(
        ({ toolType }) => toolType === ToolType.Validator
      )
    )
  }
}
