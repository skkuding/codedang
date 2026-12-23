package solution

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/skkuding/codedang/apps/iris/src/common/constants"
	"github.com/skkuding/codedang/apps/iris/src/handler"
	"github.com/skkuding/codedang/apps/iris/src/loader"
	"github.com/skkuding/codedang/apps/iris/src/service/build"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox/judger"
	"github.com/stretchr/testify/require"
)

type testLog struct{ logger.Logger }

func (testLog) Log(logger.Level, string) {}

type testRunner struct {
	sandbox.Sandbox[judger.JudgerConfig, judger.ExecArgs]
}

func (testRunner) Run(_ sandbox.RunRequest, input []byte) (sandbox.RunResult, error) {
	if string(input) == "bad" {
		return sandbox.RunResult{ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUN_SUCCESS, ExitCode: 1}, ErrOutput: []byte("failed")}, nil
	}
	return sandbox.RunResult{ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUN_SUCCESS}, Output: append([]byte("out:"), input...)}, nil
}

type testStore struct{ saved []loader.ElementIn }

func (s *testStore) GetInput(_ context.Context, p, id int) (loader.ElementOut, error) {
	if p != 5 {
		return loader.ElementOut{}, fmt.Errorf("unexpected problem")
	}
	switch id {
	case 7:
		return loader.ElementOut{Id: 7, In: "A", Hidden: true}, nil
	case 9:
		return loader.ElementOut{Id: 9, In: "bad"}, nil
	case 11:
		return loader.ElementOut{Id: 12, In: "wrong"}, nil
	case 13:
		return loader.ElementOut{Id: 13, In: "B"}, nil
	default:
		return loader.ElementOut{}, fmt.Errorf("missing input")
	}
}
func (s *testStore) SaveOutput(_ context.Context, p, id int, out string, hidden bool) error {
	s.saved = append(s.saved, loader.ElementIn{ProblemId: p, Id: id, Out: out, Hidden: hidden})
	return nil
}

func TestSolutionRunAction(t *testing.T) {
	t.Setenv(handler.ToolTimeLimitEnv, "1000")
	t.Setenv(handler.ToolMemoryLimitEnv, "256")
	for _, tc := range []struct {
		name     string
		ids      []int
		failures []int
	}{
		{"success", []int{7, 13}, nil},
		{"continue after nonzero exit, mismatch and missing input", []int{7, 9, 11, 12, 13}, []int{9, 11, 12}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := &testStore{}
			task := Task{req: &SolutionRequest{ProblemId: 5, TestcaseIds: tc.ids}, tcManager: store, sandbox: testRunner{}, logger: testLog{},
				buildUnits: []*build.BuildUnit{{Name: SolutionUnitName, Dir: "solution"}}}
			var messages []handler.ResultMessage
			task.RunAction(t.Context(), "", func(m handler.ResultMessage, _ ...constants.MessageType) { messages = append(messages, m) })
			require.Len(t, messages, 1)
			var result SolutionToolResult
			require.NoError(t, json.Unmarshal(messages[0].Result, &result))
			require.Equal(t, len(tc.ids), result.RequestedCount)
			require.Equal(t, 2, result.GeneratedCount)
			require.Equal(t, []int{7, 13}, result.TestcaseIds)
			require.Equal(t, []loader.ElementIn{{ProblemId: 5, Id: 7, Out: "out:A", Hidden: true}, {ProblemId: 5, Id: 13, Out: "out:B"}}, store.saved)
			require.Len(t, result.Errors, len(tc.failures))
			if len(tc.failures) == 0 {
				require.NoError(t, messages[0].Err)
				return
			}
			require.Error(t, messages[0].Err)
			for i, id := range tc.failures {
				require.Equal(t, id, result.Errors[i].TestcaseId)
			}
			require.Equal(t, "failed", result.Errors[0].Stderr)
			require.Contains(t, result.Errors[1].Message, "ID mismatch")
			require.Contains(t, result.Errors[2].Message, "missing input")
		})
	}
}

func TestSolutionRequestIDs(t *testing.T) {
	r := SolutionRequest{ProblemId: 1, SolutionLanguage: "Cpp", SolutionCode: "int main(){}", TestcaseIds: []int{7, 13}}
	_, err := r.Validate()
	require.NoError(t, err)
	for _, ids := range [][]int{nil, {0}, {-1}, {7, 7}} {
		r.TestcaseIds = ids
		_, err = r.Validate()
		require.Error(t, err)
	}
}
