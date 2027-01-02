import {
  DELETE_MANDEULDANG_SOLUTION,
  DELETE_MANDEULDANG_TOOL,
  RUN_VALIDATOR,
  UPLOAD_MANDEULDANG_SOLUTION,
  UPLOAD_MANDEULDANG_TOOL
} from '@/graphql/mandeuldang/mutations'
import {
  GET_MANDEULDANG_PROBLEM_FILES,
  GET_MANDEULDANG_RUN_REQUESTS
} from '@/graphql/mandeuldang/queries'
import type { ApolloClient } from '@apollo/client'
import { Language, MandeuldangRunStatus, ToolType } from '@generated/graphql'
import type { VerificationResult } from './types'

type Client = ApolloClient<object>

const POLLING_INTERVAL_MS = 1000
const MAX_POLLING_COUNT = 120

const VALIDATOR_EXTENSIONS = ['cpp', 'cc', 'cxx']

const LANGUAGE_BY_EXTENSION: Record<string, Language | undefined> = {
  c: Language.C,
  cpp: Language.Cpp,
  cc: Language.Cpp,
  cxx: Language.Cpp,
  java: Language.Java,
  py: Language.Python3,
  go: Language.Golang
}

const getExtension = (fileName: string) => fileName.split('.').pop() ?? ''

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

// 업로드/삭제 후 화면의 파일 정보를 서버 데이터로 다시 불러옴
const refetchFiles = {
  refetchQueries: [GET_MANDEULDANG_PROBLEM_FILES],
  awaitRefetchQueries: true
}

export const uploadSolution = async (
  client: Client,
  problemId: number,
  file: File
) => {
  const language = LANGUAGE_BY_EXTENSION[getExtension(file.name)]
  if (!language) {
    throw new Error('지원하지 않는 파일 형식입니다.')
  }
  await client.mutate({
    mutation: UPLOAD_MANDEULDANG_SOLUTION,
    variables: { input: { problemId, language, file } },
    ...refetchFiles
  })
}

export const deleteSolution = async (client: Client, problemId: number) => {
  await client.mutate({
    mutation: DELETE_MANDEULDANG_SOLUTION,
    variables: { problemId },
    ...refetchFiles
  })
}

export const uploadValidator = async (
  client: Client,
  problemId: number,
  file: File
) => {
  if (!VALIDATOR_EXTENSIONS.includes(getExtension(file.name))) {
    throw new Error('Validator는 C++ 파일(.cpp, .cc, .cxx)만 가능합니다.')
  }
  await client.mutate({
    mutation: UPLOAD_MANDEULDANG_TOOL,
    variables: { input: { problemId, toolType: ToolType.Validator, file } },
    ...refetchFiles
  })
}

export const deleteValidator = async (client: Client, problemId: number) => {
  await client.mutate({
    mutation: DELETE_MANDEULDANG_TOOL,
    variables: { problemId, toolType: ToolType.Validator },
    ...refetchFiles
  })
}

/**
 * Validator 실행을 요청한 뒤, 끝날 때까지 1초마다 상태를 조회합니다.
 */
export const runValidation = async (
  client: Client,
  problemId: number,
  onRunning: () => void
): Promise<VerificationResult> => {
  const { data } = await client.mutate({
    mutation: RUN_VALIDATOR,
    variables: { problemId }
  })
  const requestId = data?.runValidator.id

  for (let count = 0; count < MAX_POLLING_COUNT; count++) {
    await wait(POLLING_INTERVAL_MS)

    const { data: runData } = await client.query({
      query: GET_MANDEULDANG_RUN_REQUESTS,
      variables: { id: problemId },
      fetchPolicy: 'no-cache'
    })
    const run = runData.getMandeuldangProblem.mandeuldangRunRequests?.find(
      ({ id }) => id === requestId
    )

    if (!run) {
      throw new Error('검증 상태를 조회하지 못했습니다.')
    }
    if (run.status === MandeuldangRunStatus.Running) {
      onRunning()
    }
    if (run.status === MandeuldangRunStatus.Success) {
      return { isPassed: true, verifiedAt: run.completedAt }
    }
    if (run.status === MandeuldangRunStatus.Failed) {
      // resultCode가 0이면 실행은 성공했지만 조건을 벗어난 입력값이 있는 경우
      if (run.resultCode === 0) {
        return { isPassed: false, verifiedAt: run.completedAt }
      }
      throw new Error(`Validator 실행 실패 (code: ${run.resultCode ?? '-'})`)
    }
  }

  throw new Error('검증 시간이 초과되었습니다.')
}
