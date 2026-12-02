package judge

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/skkuding/codedang/apps/iris/src/common/constants"
	"github.com/skkuding/codedang/apps/iris/src/common/taskerror"
	"github.com/skkuding/codedang/apps/iris/src/handler"
	"github.com/skkuding/codedang/apps/iris/src/loader"
	"github.com/skkuding/codedang/apps/iris/src/router/response"
	"github.com/skkuding/codedang/apps/iris/src/service/build"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/skkuding/codedang/apps/iris/src/service/testcase"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/trace/noop"
)

type capturedMessage struct {
	msg   handler.ResultMessage
	types []constants.MessageType
}

func makeCollector() (*[]capturedMessage, handler.ResultSender) {
	var collected []capturedMessage
	sender := func(result handler.ResultMessage, messageType ...constants.MessageType) {
		collected = append(collected, capturedMessage{
			msg:   result,
			types: messageType,
		})
	}
	return &collected, sender
}

func decodeJudgeResponse(t *testing.T, data []byte) response.JudgeResponse {
	t.Helper()
	var resp response.JudgeResponse
	require.NoError(t, json.Unmarshal(data, &resp))
	return resp
}

func decodeSubmissionResponse(t *testing.T, data []byte) response.SubmissionResponse {
	t.Helper()
	var resp response.SubmissionResponse
	require.NoError(t, json.Unmarshal(data, &resp))
	return resp
}

func decodeJudgeResult(t *testing.T, raw json.RawMessage) JudgeResult {
	t.Helper()
	var res JudgeResult
	require.NoError(t, json.Unmarshal(raw, &res))
	return res
}

func TestTaskGetDebugString(t *testing.T) {
	t.Parallel()

	var nilTask *Task
	assert.Equal(t, "judge.Task<nil>", nilTask.GetDebugString())

	noReqTask := &Task{}
	assert.Equal(t, "judge.Task{req:nil}", noReqTask.GetDebugString())

	validTask := &Task{
		req: &JudgeRequest{
			ProblemId: 99,
			Language:  "Cpp",
		},
		tcFilter: testcase.HIDDEN_ONLY,
	}
	assert.Equal(t, "judge.Task{problemId:99,language:Cpp,tcFilter:2}", validTask.GetDebugString())
}

func TestJudgeResultSetJudgeExecResult(t *testing.T) {
	t.Parallel()

	var res JudgeResult
	res.SetJudgeExecResult(sandbox.ExecResult{
		CpuTime:   12,
		RealTime:  34,
		Memory:    4096,
		Signal:    11,
		ExitCode:  139,
		ErrorCode: 2,
	})

	assert.Equal(t, 12, res.CpuTime)
	assert.Equal(t, 34, res.RealTime)
	assert.Equal(t, 4096, res.Memory)
	assert.Equal(t, 11, res.Signal)
	assert.Equal(t, 139, res.ExitCode)
	assert.Equal(t, 2, res.ErrorCode)
}

func TestTaskSendSetupFailure(t *testing.T) {
	t.Parallel()

	task := &Task{}
	collected, send := makeCollector()
	taskErr := &handler.TaskError{
		Handler: "runner",
		Code:    handler.COMPILE_ERROR,
		UserMsg: "syntax error",
		Level:   logger.INFO,
		Err:     errors.New("syntax error"),
	}

	task.SendSetupFailure("123", taskErr, send)

	require.Len(t, *collected, 2)
	assert.Empty(t, (*collected)[0].types)
	judgeResp := decodeJudgeResponse(t, (*collected)[0].msg.EncodedResponse)
	assert.Equal(t, 123, judgeResp.SubmissionId)
	assert.Equal(t, taskerror.COMPILE_ERROR, judgeResp.JudgeResultCode)
	assert.Equal(t, "syntax error", judgeResp.Error)

	assert.Equal(t, []constants.MessageType{constants.Submission}, (*collected)[1].types)
	subResp := decodeSubmissionResponse(t, (*collected)[1].msg.EncodedResponse)
	assert.Equal(t, 123, subResp.SubmissionId)
	require.Len(t, subResp.JudgeResults, 1)
	assert.Equal(t, taskerror.COMPILE_ERROR, subResp.JudgeResults[0].JudgeResultCode)
}

func TestTaskRunAction(t *testing.T) {
	tracer := noop.NewTracerProvider().Tracer("test")

	t.Run("missing build unit sends server error and submission summary", func(t *testing.T) {
		t.Parallel()
		for _, units := range [][]*build.BuildUnit{nil, {nil}} {
			task := &Task{
				req:        &JudgeRequest{ProblemId: 1, TimeLimit: 1000, MemoryLimit: 128},
				buildUnits: units,
				logger:     &stubLogger{},
				tracer:     tracer,
			}
			collected, send := makeCollector()

			task.RunAction(context.Background(), "10", send)

			require.Len(t, *collected, 2)
			judgeResp := decodeJudgeResponse(t, (*collected)[0].msg.EncodedResponse)
			assert.Equal(t, taskerror.SERVER_ERROR, judgeResp.JudgeResultCode)
			assert.Equal(t, "Internal server error", judgeResp.Error)

			assert.Equal(t, []constants.MessageType{constants.Submission}, (*collected)[1].types)
			subResp := decodeSubmissionResponse(t, (*collected)[1].msg.EncodedResponse)
			require.Len(t, subResp.JudgeResults, 1)
			assert.Equal(t, taskerror.SERVER_ERROR, subResp.JudgeResults[0].JudgeResultCode)
		}
	})

	t.Run("testcase manager error sends testcase error", func(t *testing.T) {
		t.Parallel()
		tcReader := &stubTestcaseReader{err: errors.New("s3 unavailable")}
		task := &Task{
			req:        &JudgeRequest{ProblemId: 55, TimeLimit: 1000, MemoryLimit: 128},
			tcFilter:   testcase.HIDDEN_ONLY,
			buildUnits: []*build.BuildUnit{{Name: "default", Dir: "dir", ParsedLang: sandbox.CPP}},
			tcManager:  tcReader,
			sandbox:    &stubSandbox{},
			logger:     &stubLogger{},
			tracer:     tracer,
		}
		collected, send := makeCollector()

		task.RunAction(context.Background(), "20", send)

		assert.True(t, tcReader.called)
		assert.Equal(t, "55", tcReader.lastProblem)
		assert.Equal(t, testcase.HIDDEN_ONLY, tcReader.lastFilter)

		require.Len(t, *collected, 2)
		judgeResp := decodeJudgeResponse(t, (*collected)[0].msg.EncodedResponse)
		assert.Equal(t, taskerror.TESTCASE_ERROR, judgeResp.JudgeResultCode)
		assert.Equal(t, "Internal server error", judgeResp.Error)
	})

	t.Run("user testcases bypass testcase manager and grade accepted and wrong answer", func(t *testing.T) {
		t.Parallel()
		tcReader := &stubTestcaseReader{}
		userTCs := []loader.ElementOut{
			{Id: 1, In: "1 2\n", Out: "3\n"},
			{Id: 2, In: "3 4\n", Out: "7\n"},
		}
		sb := &stubSandbox{
			runFn: func(req sandbox.RunRequest, input []byte) (sandbox.RunResult, error) {
				if req.Order == 0 {
					assert.Equal(t, []byte("1 2\n"), input)
					return sandbox.RunResult{
						Output:     []byte("3\n"),
						ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUN_SUCCESS, CpuTime: 5, Memory: 1024},
					}, nil
				}
				return sandbox.RunResult{
					Output:     []byte("999\n"),
					ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUN_SUCCESS, CpuTime: 6, Memory: 1024},
				}, nil
			},
		}
		task := &Task{
			req: &JudgeRequest{
				ProblemId:     1,
				TimeLimit:     1000,
				MemoryLimit:   128,
				UserTestcases: &userTCs,
			},
			buildUnits: []*build.BuildUnit{{Name: "default", Dir: "dir", ParsedLang: sandbox.CPP}},
			tcManager:  tcReader,
			sandbox:    sb,
			logger:     &stubLogger{},
			tracer:     tracer,
		}
		collected, send := makeCollector()

		task.RunAction(context.Background(), "30", send)

		assert.False(t, tcReader.called)
		require.Len(t, *collected, 3)

		first := decodeJudgeResponse(t, (*collected)[0].msg.EncodedResponse)
		assert.Equal(t, taskerror.ACCEPTED, first.JudgeResultCode)
		firstRes := decodeJudgeResult(t, first.JudgeResult)
		assert.Equal(t, 1, firstRes.TestcaseId)
		assert.Equal(t, "3\n", firstRes.Output)
		assert.Equal(t, 5, firstRes.CpuTime)

		second := decodeJudgeResponse(t, (*collected)[1].msg.EncodedResponse)
		assert.Equal(t, taskerror.WRONG_ANSWER, second.JudgeResultCode)
		secondRes := decodeJudgeResult(t, second.JudgeResult)
		assert.Equal(t, 2, secondRes.TestcaseId)
		assert.Equal(t, "999\n", secondRes.Output)

		sub := decodeSubmissionResponse(t, (*collected)[2].msg.EncodedResponse)
		assert.Equal(t, 30, sub.SubmissionId)
		require.Len(t, sub.JudgeResults, 2)
		assert.Equal(t, taskerror.ACCEPTED, sub.JudgeResults[0].JudgeResultCode)
		assert.Equal(t, taskerror.WRONG_ANSWER, sub.JudgeResults[1].JudgeResultCode)
	})

	t.Run("stopOnNotAccepted cancels remaining testcases after first non-accepted", func(t *testing.T) {
		t.Parallel()
		tcReader := &stubTestcaseReader{
			tc: testcase.Testcase{
				Elements: []loader.ElementOut{
					{Id: 101, In: "a", Out: "ok"},
					{Id: 102, In: "b", Out: "ok"},
					{Id: 103, In: "c", Out: "ok"},
				},
			},
		}
		runCalls := 0
		sb := &stubSandbox{
			runFn: func(req sandbox.RunRequest, _ []byte) (sandbox.RunResult, error) {
				runCalls++
				return sandbox.RunResult{
					Output:     []byte("wrong"),
					ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUN_SUCCESS},
				}, nil
			},
		}
		task := &Task{
			req: &JudgeRequest{
				ProblemId:         1,
				TimeLimit:         1000,
				MemoryLimit:       128,
				StopOnNotAccepted: true,
			},
			buildUnits: []*build.BuildUnit{{Name: "default", Dir: "dir", ParsedLang: sandbox.CPP}},
			tcManager:  tcReader,
			sandbox:    sb,
			logger:     &stubLogger{},
			tracer:     tracer,
		}
		collected, send := makeCollector()

		task.RunAction(context.Background(), "40", send)

		assert.Equal(t, 1, runCalls)
		require.Len(t, *collected, 4)

		r0 := decodeJudgeResponse(t, (*collected)[0].msg.EncodedResponse)
		assert.Equal(t, taskerror.WRONG_ANSWER, r0.JudgeResultCode)

		for idx, expectedTCID := range []int{102, 103} {
			canceled := decodeJudgeResponse(t, (*collected)[idx+1].msg.EncodedResponse)
			assert.Equal(t, taskerror.CANCELED, canceled.JudgeResultCode)
			res := decodeJudgeResult(t, canceled.JudgeResult)
			assert.Equal(t, expectedTCID, res.TestcaseId)
			assert.Equal(t, "Execution canceled due to previous test case failure", res.Error)
		}

		sub := decodeSubmissionResponse(t, (*collected)[3].msg.EncodedResponse)
		require.Len(t, sub.JudgeResults, 3)
	})

	t.Run("cancelled context before loop sends canceled error", func(t *testing.T) {
		t.Parallel()
		ctx, cancel := context.WithCancel(context.Background())
		cancel()

		userTCs := []loader.ElementOut{{Id: 1, In: "1", Out: "1"}}
		task := &Task{
			req: &JudgeRequest{
				ProblemId:     1,
				TimeLimit:     1000,
				MemoryLimit:   128,
				UserTestcases: &userTCs,
			},
			buildUnits: []*build.BuildUnit{{Name: "default", Dir: "dir", ParsedLang: sandbox.CPP}},
			sandbox:    &stubSandbox{},
			logger:     &stubLogger{},
			tracer:     tracer,
		}
		collected, send := makeCollector()

		task.RunAction(ctx, "50", send)

		require.Len(t, *collected, 2)
		resp := decodeJudgeResponse(t, (*collected)[0].msg.EncodedResponse)
		assert.Equal(t, taskerror.CANCELED, resp.JudgeResultCode)
	})

	t.Run("context canceled during sandbox run stops loop early", func(t *testing.T) {
		t.Parallel()
		ctx, cancel := context.WithCancel(context.Background())

		userTCs := []loader.ElementOut{
			{Id: 1, In: "1", Out: "1"},
			{Id: 2, In: "2", Out: "2"},
		}
		runCalls := 0
		sb := &stubSandbox{
			runFn: func(_ sandbox.RunRequest, _ []byte) (sandbox.RunResult, error) {
				runCalls++
				cancel()
				return sandbox.RunResult{
					Output:     []byte("1"),
					ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUN_SUCCESS},
				}, nil
			},
		}
		task := &Task{
			req: &JudgeRequest{
				ProblemId:     1,
				TimeLimit:     1000,
				MemoryLimit:   128,
				UserTestcases: &userTCs,
			},
			buildUnits: []*build.BuildUnit{{Name: "default", Dir: "dir", ParsedLang: sandbox.CPP}},
			sandbox:    sb,
			logger:     &stubLogger{},
			tracer:     tracer,
		}
		collected, send := makeCollector()

		task.RunAction(ctx, "51", send)

		assert.Equal(t, 1, runCalls)
		require.Len(t, *collected, 2)
		assert.Equal(t, []constants.MessageType{constants.Submission}, (*collected)[1].types)
	})

	t.Run("sandbox error, non-success status, output truncation, and cgroup cleanup", func(t *testing.T) {
		t.Parallel()
		cgroupDir := filepath.Join(t.TempDir(), "cgroup-run-0")
		require.NoError(t, os.MkdirAll(cgroupDir, 0755))

		bigOutput := strings.Repeat("a", constants.MAX_OUTPUT+128)
		userTCs := []loader.ElementOut{
			{Id: 1, In: "1", Out: "x"},
			{Id: 2, In: "2", Out: "x"},
			{Id: 3, In: "3", Out: "x"},
		}
		log := &stubLogger{}
		sb := &stubSandbox{
			runFn: func(req sandbox.RunRequest, _ []byte) (sandbox.RunResult, error) {
				switch req.Order {
				case 0:
					return sandbox.RunResult{
						ErrOutput: []byte("exec boom"),
						ExecResult: sandbox.ExecResult{
							StatusCode: sandbox.SERVER_ERROR,
							CgroupPath: cgroupDir,
						},
					}, errors.New("sandbox failed")
				case 1:
					return sandbox.RunResult{
						Output: []byte("partial"),
						ExecResult: sandbox.ExecResult{
							StatusCode: sandbox.CPU_TIME_LIMIT_EXCEEDED,
							CpuTime:    1001,
						},
					}, nil
				default:
					return sandbox.RunResult{
						Output: []byte(bigOutput),
						ExecResult: sandbox.ExecResult{
							StatusCode: sandbox.RUN_SUCCESS,
						},
					}, nil
				}
			},
		}
		task := &Task{
			req: &JudgeRequest{
				ProblemId:     1,
				TimeLimit:     1000,
				MemoryLimit:   128,
				UserTestcases: &userTCs,
			},
			buildUnits: []*build.BuildUnit{{Name: "default", Dir: "dir", ParsedLang: sandbox.CPP}},
			sandbox:    sb,
			logger:     log,
			tracer:     tracer,
		}
		collected, send := makeCollector()

		task.RunAction(context.Background(), "60", send)

		_, statErr := os.Stat(cgroupDir)
		assert.True(t, os.IsNotExist(statErr), "cgroup directory should be removed")

		require.Len(t, *collected, 4)

		r0 := decodeJudgeResponse(t, (*collected)[0].msg.EncodedResponse)
		assert.Equal(t, taskerror.SERVER_ERROR, r0.JudgeResultCode)
		res0 := decodeJudgeResult(t, r0.JudgeResult)
		assert.Equal(t, "exec boom", res0.Error)

		r1 := decodeJudgeResponse(t, (*collected)[1].msg.EncodedResponse)
		assert.Equal(t, taskerror.CPU_TIME_LIMIT_EXCEEDED, r1.JudgeResultCode)
		res1 := decodeJudgeResult(t, r1.JudgeResult)
		assert.Equal(t, 1001, res1.CpuTime)
		assert.Equal(t, "partial", res1.Output)

		r2 := decodeJudgeResponse(t, (*collected)[2].msg.EncodedResponse)
		assert.Equal(t, taskerror.WRONG_ANSWER, r2.JudgeResultCode)
		res2 := decodeJudgeResult(t, r2.JudgeResult)
		assert.Len(t, res2.Output, constants.MAX_OUTPUT)

		assert.NotEmpty(t, log.logs)
		assert.Equal(t, logger.ERROR, log.logs[0].level)
	})
}
