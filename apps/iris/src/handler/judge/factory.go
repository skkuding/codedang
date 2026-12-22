package judge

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

// NewFactory returns a factory that creates judge tasks.
func NewFactory(tcManager testcase.TestcaseReader, sandbox sandbox.Sandbox[judger.JudgerConfig, judger.ExecArgs], logger logger.Logger, tracer trace.Tracer) *Factory {
	return &Factory{
		tcManager: tcManager,
		sandbox:   sandbox,
		logger:    logger,
		tracer:    tracer,
	}
}

// Create parses and validates a judge request and returns a task that builds
// the code once and judges it against the testcases. taskType is not used, so
// judge and specialJudge requests get the same task. With
// judgeOnlyHiddenTestcases, only hidden stored testcases are used.
// It returns a SERVER_ERROR TaskError if the body cannot be parsed or fails
// validation.
func (f *Factory) Create(taskType string, data []byte) (handler.Task, error) {
	req := JudgeRequest{}

	err := json.Unmarshal(data, &req)
	if err != nil {
		return nil, handler.NewTaskError("judge", handler.SERVER_ERROR, logger.ERROR, fmt.Errorf("unmarshal failed: %w", err))
	}
	validReq, err := req.Validate()
	if err != nil {
		return nil, handler.NewTaskError("judge", handler.SERVER_ERROR, logger.ERROR, fmt.Errorf("validation failed: %w", err))
	}

	tcFilter := testcase.TestcaseFilterCode(testcase.ALL)
	if validReq.JudgeOnlyHiddenTestcases {
		tcFilter = testcase.HIDDEN_ONLY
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
