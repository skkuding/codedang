package run

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strconv"

	instrumentation "github.com/skkuding/codedang/apps/iris/src"
	"github.com/skkuding/codedang/apps/iris/src/common/constants"
	"github.com/skkuding/codedang/apps/iris/src/handler"
	"github.com/skkuding/codedang/apps/iris/src/loader"
	"github.com/skkuding/codedang/apps/iris/src/router/response"
	"github.com/skkuding/codedang/apps/iris/src/service/build"
	"github.com/skkuding/codedang/apps/iris/src/service/grader"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox/judger"
	"github.com/skkuding/codedang/apps/iris/src/service/testcase"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
)

type Task struct {
	req        *RunRequest
	tcFilter   testcase.TestcaseFilterCode
	buildUnits []*build.BuildUnit
	tcManager  testcase.TestcaseReader
	sandbox    sandbox.Sandbox[judger.JudgerConfig, judger.ExecArgs]
	logger     logger.Logger
	tracer     trace.Tracer
}

// GetDebugString returns a short description of the task for logs. It is safe
// to call on a nil task.
func (t *Task) GetDebugString() string {
	if t == nil {
		return "run.Task<nil>"
	}
	if t.req == nil {
		return "run.Task{req:nil}"
	}
	return fmt.Sprintf("run.Task{problemId:%d,language:%s,tcFilter:%d}", t.req.ProblemId, t.req.Language, t.tcFilter)
}

// GetBuildUnits returns the build units that the runner sets up before
// RunAction.
func (t *Task) GetBuildUnits() []*build.BuildUnit {
	return t.buildUnits
}

// RunAction runs the code against each testcase in order and sends a judge
// response for each one, then a run submission response that contains them
// all. It uses the user testcases in the request when they are given;
// otherwise it loads the stored testcases with the task's filter.
//
// With stopOnNotAccepted, the testcases after the first one that is not
// accepted are sent as CANCELED without running. If ctx is done before a
// testcase starts, it sends CANCELED and stops; a testcase that has started
// runs to completion. The submission response is passed to sendMessage on
// every return path.
func (t *Task) RunAction(ctx context.Context, messageID string, sendMessage handler.ResultSender) {
	judgeResults := make([]*response.JudgeResponse, 0)
	sendResult := func(result handler.ResultMessage) {
		judgeResponse := response.NewJudgeResponse(messageID, result.Result, result.Err)
		judgeResults = append(judgeResults, judgeResponse)
		sendMessage(handler.ResultMessage{EncodedResponse: judgeResponse.Marshal()})
	}
	defer func() {
		sendMessage(handler.ResultMessage{EncodedResponse: response.NewSubmissionResponse(messageID, judgeResults).Marshal()}, constants.RunSubmission)
	}()

	validReq := t.req
	if len(t.buildUnits) == 0 || t.buildUnits[0] == nil {
		sendResult(handler.ResultMessage{Result: nil, Err: handler.NewTaskError("run", handler.SERVER_ERROR, logger.ERROR, fmt.Errorf("run build unit not found"))})
		return
	}

	var tc testcase.Testcase
	if validReq.UserTestcases != nil {
		tc = testcase.Testcase{Elements: *validReq.UserTestcases}
	} else {
		res, err := t.tcManager.GetTestcase(ctx, strconv.Itoa(validReq.ProblemId), t.tcFilter)
		if err != nil {
			sendResult(handler.ResultMessage{Result: nil, Err: handler.NewTaskError("run", handler.TESTCASE_ERROR, logger.ERROR, fmt.Errorf("get testcase failed: %w", err))})
			return
		}

		tc = res
	}

	for tcID, element := range tc.Elements {
		if err := ctx.Err(); err != nil {
			sendResult(handler.ResultMessage{Result: nil, Err: handler.NewTaskError("run", handler.CANCELED, logger.INFO, err)})
			return
		}
		judgeResult := t.runTestcase(ctx, tcID, validReq, element)
		sendResult(judgeResult.message)
		if ctx.Err() != nil {
			return
		}
		if validReq.StopOnNotAccepted && judgeResult.code != handler.ACCEPTED {
			for idxToCancel := tcID + 1; idxToCancel < len(tc.Elements); idxToCancel++ {
				canceledResult := RunResult{
					TestcaseId: tc.Elements[idxToCancel].Id,
					Error:      "Execution canceled due to previous test case failure",
				}

				marshaledRes, err := json.Marshal(canceledResult)
				if err != nil {
					sendResult(handler.ResultMessage{Result: nil, Err: handler.NewTaskError("run", handler.SERVER_ERROR, logger.ERROR, fmt.Errorf("marshal failed"))})
					return
				}
				sendResult(handler.ResultMessage{Result: marshaledRes, Err: handler.ParseError(canceledResult, handler.CANCELED)})
			}
			return
		}
	}
}

// SendSetupFailure sends taskErr as the only judge response, followed by a run
// submission response that contains it.
func (t *Task) SendSetupFailure(messageID string, taskErr error, sendMessage handler.ResultSender) {
	judgeResponse := response.NewJudgeResponse(messageID, nil, taskErr)
	sendMessage(handler.ResultMessage{EncodedResponse: judgeResponse.Marshal()})
	sendMessage(handler.ResultMessage{
		EncodedResponse: response.NewSubmissionResponse(messageID, []*response.JudgeResponse{judgeResponse}).Marshal(),
	}, constants.RunSubmission)
}

type runTestcaseResult struct {
	code    handler.ResultCode
	message handler.ResultMessage
}

// runTestcase runs the code on one testcase, grades the output, and returns the
// result code with the message to send. It removes the run's cgroup directory
// and truncates the output to MAX_OUTPUT bytes. If ctx is already done, it
// returns CANCELED without running.
//
// If the sandbox returns an error, grading is skipped and the code comes from
// the status in the returned result. An empty result has status RUN_SUCCESS,
// so it is reported as ACCEPTED.
func (t *Task) runTestcase(ctx context.Context, idx int, validReq *RunRequest,
	tc loader.ElementOut) runTestcaseResult {
	ctx, childSpan := t.tracer.Start(
		ctx,
		instrumentation.GetSemanticSpanName("run-handler", "runTestcase"),
		trace.WithAttributes(attribute.String("problemId", strconv.Itoa(validReq.ProblemId)), attribute.String("testcaseId", strconv.Itoa(tc.Id))),
	)
	defer childSpan.End()

	if err := ctx.Err(); err != nil {
		return runTestcaseResult{code: handler.CANCELED, message: handler.ResultMessage{Err: handler.NewTaskError("run", handler.CANCELED, logger.INFO, err)}}
	}

	res := RunResult{TestcaseId: tc.Id}

	runResult, err := t.buildUnits[0].Run(t.sandbox, sandbox.RunRequest{
		Order:       idx,
		TimeLimit:   validReq.TimeLimit,
		MemoryLimit: validReq.MemoryLimit,
	}, []byte(tc.In))

	var accepted bool
	judgeResultCode := handler.SandboxStatusCodeToJudgeResultCode(runResult.ExecResult.StatusCode)

	// Cgroup 경로 삭제
	if runResult.ExecResult.CgroupPath != "" {
		if err := os.RemoveAll(runResult.ExecResult.CgroupPath); err != nil {
			t.logger.Log(logger.WARN, fmt.Sprintf("failed to clean up run cgroup dir %s: %v", runResult.ExecResult.CgroupPath, err))
		}
	}

	if err != nil {
		t.logger.Log(logger.ERROR, fmt.Sprintf("Error while running sandbox: %s", err.Error()))
		res.Error = string(runResult.ErrOutput)
		goto Send
	}

	res.SetRunExecResult(runResult.ExecResult)
	res.Output = string(runResult.Output)

	if len(res.Output) > constants.MAX_OUTPUT {
		res.Output = res.Output[:constants.MAX_OUTPUT]
	}

	if runResult.ExecResult.StatusCode != sandbox.RUN_SUCCESS {
		goto Send
	}

	accepted = grader.Grade([]byte(tc.Out), runResult.Output)

	if !accepted {
		judgeResultCode = handler.WRONG_ANSWER
	}

Send:
	marshaledRes, err := json.Marshal(res)
	if err != nil {
		return runTestcaseResult{
			code: judgeResultCode,
			message: handler.ResultMessage{
				Result: nil,
				Err:    handler.NewTaskError("run", handler.SERVER_ERROR, logger.ERROR, fmt.Errorf("marshal failed")),
			},
		}
	} else {
		return runTestcaseResult{
			code: judgeResultCode,
			message: handler.ResultMessage{
				Result: marshaledRes,
				Err:    handler.ParseError(res, judgeResultCode),
			},
		}
	}
}
