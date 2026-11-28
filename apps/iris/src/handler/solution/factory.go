package solution

import (
	"encoding/json"
	"fmt"

	"github.com/skkuding/codedang/apps/iris/src/handler"
	"github.com/skkuding/codedang/apps/iris/src/service/build"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox/judger"
	"github.com/skkuding/codedang/apps/iris/src/service/testcase"
)

type Factory struct {
	tcManager testcase.SolutionTestcaseStore
	sandbox   sandbox.Sandbox[judger.JudgerConfig, judger.ExecArgs]
	logger    logger.Logger
}

func NewFactory(
	tcManager testcase.SolutionTestcaseStore,
	sandbox sandbox.Sandbox[judger.JudgerConfig, judger.ExecArgs],
	logger logger.Logger,
) *Factory {
	return &Factory{
		tcManager: tcManager,
		sandbox:   sandbox,
		logger:    logger,
	}
}

func (f *Factory) Create(_ string, data []byte) (handler.Task, error) {
	req := SolutionRequest{}
	if err := json.Unmarshal(data, &req); err != nil {
		return nil, handler.NewTaskError(
			"solution",
			handler.SERVER_ERROR,
			logger.ERROR,
			fmt.Errorf("unmarshal failed: %w", err),
		)
	}

	validReq, err := req.Validate()
	if err != nil {
		return nil, handler.NewTaskError(
			"solution",
			handler.SERVER_ERROR,
			logger.ERROR,
			fmt.Errorf("validation failed: %w", err),
		)
	}

	return &Task{
		req: validReq,
		buildUnits: []*build.BuildUnit{
			{
				Name:     SolutionUnitName,
				Code:     validReq.SolutionCode,
				Language: validReq.SolutionLanguage,
			},
		},
		tcManager: f.tcManager,
		sandbox:   f.sandbox,
		logger:    f.logger,
	}, nil
}
