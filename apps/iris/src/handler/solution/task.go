package solution

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/skkuding/codedang/apps/iris/src/handler"
	"github.com/skkuding/codedang/apps/iris/src/service/build"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox/judger"
	"github.com/skkuding/codedang/apps/iris/src/service/testcase"
)

type Task struct {
	req        *SolutionRequest
	buildUnits []*build.BuildUnit
	tcManager  testcase.SolutionTestcaseStore
	sandbox    sandbox.Sandbox[judger.JudgerConfig, judger.ExecArgs]
	logger     logger.Logger
}

func (t *Task) GetDebugString() string {
	if t == nil {
		return "solution.Task<nil>"
	}
	if t.req == nil {
		return "solution.Task{req:nil}"
	}

	return fmt.Sprintf(
		"solution.Task{problemId:%d,language:%s,testcaseCount:%d}",
		t.req.ProblemId,
		t.req.SolutionLanguage,
		len(t.req.TestcaseIds),
	)
}

func (t *Task) GetBuildUnits() []*build.BuildUnit {
	return t.buildUnits
}

func (t *Task) RunAction(
	ctx context.Context,
	_ string,
	sendResult handler.ResultSender,
) {
	var solutionUnit *build.BuildUnit
	for _, unit := range t.buildUnits {
		if unit.Name == SolutionUnitName {
			solutionUnit = unit
			break
		}
	}

	if solutionUnit == nil || solutionUnit.Dir == "" {
		sendResult(handler.ResultMessage{
			Err: handler.NewTaskError(
				"solution",
				handler.SERVER_ERROR,
				logger.ERROR,
				fmt.Errorf("solution build unit not found"),
			),
		})
		return
	}

	limits, err := handler.ToolLimitsFromEnv()
	if err != nil {
		sendResult(handler.ResultMessage{
			Err: handler.NewTaskError(
				"solution",
				handler.SERVER_ERROR,
				logger.ERROR,
				err,
			),
		})
		return
	}

	result := SolutionToolResult{
		RequestedCount: len(t.req.TestcaseIds),
		TestcaseIds:    make([]int, 0, len(t.req.TestcaseIds)),
	}

	for index, testcaseId := range t.req.TestcaseIds {
		if err := ctx.Err(); err != nil {
			t.sendResult(sendResult, result, err)
			return
		}

		if testcaseErr := t.runOne(
			ctx,
			index,
			testcaseId,
			solutionUnit,
			limits,
		); testcaseErr != nil {
			result.Errors = append(result.Errors, *testcaseErr)
			t.logger.Log(
				logger.ERROR,
				fmt.Sprintf(
					"Solution failed for problemId=%d testcaseId=%d: %s",
					t.req.ProblemId,
					testcaseId,
					testcaseErr.Message,
				),
			)
			continue
		}

		result.TestcaseIds = append(result.TestcaseIds, testcaseId)
		result.GeneratedCount++
	}

	var runErr error
	if len(result.Errors) > 0 {
		runErr = fmt.Errorf(
			"output generation failed for %d of %d testcases",
			len(result.Errors),
			result.RequestedCount,
		)
	}

	t.sendResult(sendResult, result, runErr)
}

func (t *Task) runOne(
	ctx context.Context,
	index int,
	testcaseId int,
	solutionUnit *build.BuildUnit,
	limits handler.ToolExecutionLimits,
) (testcaseErr *SolutionTestcaseError) {
	defer func() {
		if recovered := recover(); recovered != nil {
			testcaseErr = &SolutionTestcaseError{
				TestcaseId: testcaseId,
				Message:    fmt.Sprintf("panic while executing solution: %v", recovered),
			}
		}
	}()

	input, err := t.tcManager.GetInput(ctx, t.req.ProblemId, testcaseId)
	if err != nil {
		return &SolutionTestcaseError{
			TestcaseId: testcaseId,
			Message:    fmt.Sprintf("get input failed: %v", err),
		}
	}

	if input.Id != testcaseId {
		return &SolutionTestcaseError{
			TestcaseId: testcaseId,
			Message:    fmt.Sprintf("input ID mismatch: received %d", input.Id),
		}
	}

	if err := ctx.Err(); err != nil {
		return &SolutionTestcaseError{
			TestcaseId: testcaseId,
			Message:    err.Error(),
		}
	}

	runResult, err := solutionUnit.Run(t.sandbox, sandbox.RunRequest{
		Order:       index,
		TimeLimit:   limits.TimeLimit,
		MemoryLimit: limits.MemoryLimit,
		ExtraArgs:   []string{},
	}, []byte(input.In))
	if err != nil {
		return &SolutionTestcaseError{
			TestcaseId: testcaseId,
			Message:    fmt.Sprintf("solution run failed: %v", err),
		}
	}

	if runResult.ExecResult.StatusCode != sandbox.RUN_SUCCESS ||
		runResult.ExecResult.ExitCode != 0 {
		return &SolutionTestcaseError{
			TestcaseId: testcaseId,
			Message: fmt.Sprintf(
				"solution execution failed: status=%v exitCode=%d",
				runResult.ExecResult.StatusCode,
				runResult.ExecResult.ExitCode,
			),
			Stderr: string(runResult.ErrOutput),
		}
	}

	if err := ctx.Err(); err != nil {
		return &SolutionTestcaseError{
			TestcaseId: testcaseId,
			Message:    err.Error(),
		}
	}

	if err := t.tcManager.SaveOutput(
		ctx,
		t.req.ProblemId,
		testcaseId,
		string(runResult.Output),
		input.Hidden,
	); err != nil {
		return &SolutionTestcaseError{
			TestcaseId: testcaseId,
			Message:    fmt.Sprintf("save output failed: %v", err),
		}
	}

	return nil
}

func (t *Task) sendResult(
	sendResult handler.ResultSender,
	result SolutionToolResult,
	runErr error,
) {
	data, err := json.Marshal(result)
	if err != nil {
		sendResult(handler.ResultMessage{
			Err: handler.NewTaskError(
				"solution",
				handler.SERVER_ERROR,
				logger.ERROR,
				fmt.Errorf("marshal failed: %w", err),
			),
		})
		return
	}

	message := handler.ResultMessage{Result: data}
	if runErr != nil {
		message.Err = handler.NewTaskError(
			"solution",
			handler.SERVER_ERROR,
			logger.ERROR,
			runErr,
		)
	}

	sendResult(message)
}
