import { gql } from '@generated'

const GET_MANDEULDANG_PROBLEM_FILES = gql(`
  query GetMandeuldangProblemFiles($id: Int!) {
    getMandeuldangProblem(id: $id) {
      id
      myRole
      mandeuldangSolution {
        id
        fileName
        updateTime
      }
      mandeuldangTools {
        id
        toolType
        fileName
        updateTime
      }
    }
  }
`)

const GET_MANDEULDANG_RUN_REQUESTS = gql(`
  query GetMandeuldangRunRequests($id: Int!) {
    getMandeuldangProblem(id: $id) {
      id
      mandeuldangRunRequests {
        id
        status
        resultCode
        completedAt
      }
    }
  }
`)

export { GET_MANDEULDANG_PROBLEM_FILES, GET_MANDEULDANG_RUN_REQUESTS }
