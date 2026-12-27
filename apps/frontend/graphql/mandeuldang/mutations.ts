import { gql } from '@generated'

const UPLOAD_MANDEULDANG_SOLUTION = gql(`
  mutation UploadMandeuldangSolution($input: UploadMandeuldangSolutionInput!) {
    uploadMandeuldangSolution(input: $input) {
      id
    }
  }
`)

const DELETE_MANDEULDANG_SOLUTION = gql(`
  mutation DeleteMandeuldangSolution($problemId: Int!) {
    deleteMandeuldangSolution(problemId: $problemId) {
      id
    }
  }
`)

const UPLOAD_MANDEULDANG_TOOL = gql(`
  mutation UploadMandeuldangTool($input: UploadMandeuldangToolInput!) {
    uploadMandeuldangTool(input: $input) {
      id
    }
  }
`)

const DELETE_MANDEULDANG_TOOL = gql(`
  mutation DeleteMandeuldangTool($problemId: Int!, $toolType: ToolType!) {
    deleteMandeuldangTool(problemId: $problemId, toolType: $toolType) {
      id
    }
  }
`)

const RUN_VALIDATOR = gql(`
  mutation RunValidator($problemId: Int!) {
    runValidator(problemId: $problemId) {
      id
    }
  }
`)

export {
  DELETE_MANDEULDANG_SOLUTION,
  DELETE_MANDEULDANG_TOOL,
  RUN_VALIDATOR,
  UPLOAD_MANDEULDANG_SOLUTION,
  UPLOAD_MANDEULDANG_TOOL
}
