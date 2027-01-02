package run

import (
	"encoding/json"
	"fmt"

	"github.com/skkuding/codedang/apps/iris/src/handler"
	"github.com/skkuding/codedang/apps/iris/src/service/build"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox/judger"
	"github.com/skkuding/codedang/apps/iris/src/service/testcase"
	"go.opentelemetry.io/otel/trace"
)

type Factory struct {
	tcManager testcase.TestcaseReader
	sandbox   sandbox.Sandbox[judger.JudgerConfig, judger.ExecArgs]
	logger    logger.Logger
	tracer    trace.Tracer
}

// NewFactory returns a factory that creates run tasks.
func NewFactory(tcManager testcase.TestcaseReader, sandbox sandbox.Sandbox[judger.JudgerConfig, judger.ExecArgs], logger logger.Logger, tracer trace.Tracer) *Factory {
	return &Factory{
		tcManager: tcManager,
		sandbox:   sandbox,
		logger:    logger,
		tracer:    tracer,
	}
}

// Create parses and validates a run request and returns a task that builds the
// code once and runs it against the testcases. For taskType "run" it uses the
// public stored testcases, or all of them with containHiddenTestcases. For
// "userTestCase" it uses the public stored testcases. In both cases, user
// testcases in the request replace the stored ones.
// It returns a SERVER_ERROR TaskError if the body cannot be parsed, fails
// validation, or taskType is neither of the above.
func (f *Factory) Create(taskType string, data []byte) (handler.Task, error) {
	req := RunRequest{}

	err := json.Unmarshal(data, &req)
	if err != nil {
		return nil, handler.NewTaskError("run", handler.SERVER_ERROR, logger.ERROR, fmt.Errorf("unmarshal failed: %w", err))
	}
	validReq, err := req.Validate()
	if err != nil {
		return nil, handler.NewTaskError("run", handler.SERVER_ERROR, logger.ERROR, fmt.Errorf("validation failed: %w", err))
	}

	var tcFilter testcase.TestcaseFilterCode
	switch taskType {
	case "run":
		if validReq.ContainHiddenTestcases {
			tcFilter = testcase.ALL
		} else {
			tcFilter = testcase.PUBLIC_ONLY
		}
	case "userTestCase":
		tcFilter = testcase.PUBLIC_ONLY
	default:
		return nil, handler.NewTaskError("run", handler.SERVER_ERROR, logger.ERROR, fmt.Errorf("unknown taskType: %s", taskType))
	}

	buildUnits := []*build.BuildUnit{
		{
			Name:     "default",
			Code:     validReq.Code,
			Language: validReq.Language,
		},
	}

	task := &Task{
		req:        validReq,
		tcFilter:   tcFilter,
		buildUnits: buildUnits,
		tcManager:  f.tcManager,
		sandbox:    f.sandbox,
		logger:     f.logger,
		tracer:     f.tracer,
	}

	return task, nil
}
