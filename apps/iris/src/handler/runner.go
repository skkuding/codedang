package handler

import (
	"context"
	"fmt"
	"strconv"
	"sync"
	"time"

	instrumentation "github.com/skkuding/codedang/apps/iris/src"
	"github.com/skkuding/codedang/apps/iris/src/service/build"
	"github.com/skkuding/codedang/apps/iris/src/service/file"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox/judger"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
)

type TaskRunner struct {
	sandbox sandbox.Sandbox[judger.JudgerConfig, judger.ExecArgs]
	file    file.FileManager
	logger  logger.Logger
	tracer  trace.Tracer
}

// NewTaskRunner returns a runner that sets up and runs tasks with the given
// sandbox and file manager.
func NewTaskRunner(
	sandbox sandbox.Sandbox[judger.JudgerConfig, judger.ExecArgs],
	file file.FileManager,
	logger logger.Logger,
	tracer trace.Tracer,
) *TaskRunner {
	return &TaskRunner{
		sandbox: sandbox,
		file:    file,
		logger:  logger,
		tracer:  tracer,
	}
}

// Logger returns the runner's logger.
func (tr *TaskRunner) Logger() logger.Logger {
	return tr.logger
}

// Sandbox returns the runner's sandbox.
func (tr *TaskRunner) Sandbox() sandbox.Sandbox[judger.JudgerConfig, judger.ExecArgs] {
	return tr.sandbox
}

// Tracer returns the runner's tracer.
func (tr *TaskRunner) Tracer() trace.Tracer {
	return tr.tracer
}

// Run sets up every build unit of validReq concurrently, then calls its
// RunAction. Build directories are removed when Run returns. Setup does not
// observe ctx.
//
// If a unit fails to set up, Run waits for the others, sends a failure for the
// first failed unit in unit order, and does not call RunAction. The failure goes
// through SendSetupFailure when the task implements SetupFailureResponder.
// A nil task gets a SERVER_ERROR result.
func (tr *TaskRunner) Run(ctx context.Context, id string, validReq Task, sendResult ResultSender) {
	startedAt := time.Now()
	defer func() {
		tr.logger.Log(logger.DEBUG, fmt.Sprintf("task done: total time: %s", time.Since(startedAt)))
	}()

	handleCtx, childSpan := tr.tracer.Start(
		ctx,
		instrumentation.GetSemanticSpanName("taskRunner", "run"),
		trace.WithAttributes(attribute.Int("submissionId", func() int {
			submissionId, _ := strconv.Atoi(id)
			return submissionId
		}()),
		),
	)
	defer childSpan.End()
	tr.logger.Log(logger.INFO, fmt.Sprintf("TaskRunner started for message id: %s ", id))

	if validReq == nil {
		sendResult(ResultMessage{Err: NewTaskError("runner", SERVER_ERROR, logger.ERROR, fmt.Errorf("task must not be nil"))})
		return
	}

	// handle buildUnits
	units := validReq.GetBuildUnits()

	defer func() {
		for _, unit := range units {
			if unit != nil && unit.Dir != "" {
				if err := tr.file.RemoveDir(unit.Dir); err != nil {
					tr.logger.Log(logger.WARN, fmt.Sprintf("failed to remove build dir %s: %v", unit.Dir, err))
				}
			}
		}
	}()

	setupErrs := make([]*build.BuildUnitError, len(units))
	var wg sync.WaitGroup

	// setup buildunits concurrently
	wg.Add(len(units))
	for idx, u := range units {
		go func(index int, unit *build.BuildUnit) {
			defer wg.Done()
			if unit == nil {
				setupErrs[index] = &build.BuildUnitError{
					Unit:    fmt.Sprintf("unit-%d", index),
					Phase:   "init",
					Err:     fmt.Errorf("nil build unit at index %d", index),
					UserMsg: fmt.Sprintf("nil build unit at index %d", index),
				}
				return
			}
			if err := unit.Setup(index, len(units), tr.file, tr.sandbox); err != nil {
				setupErrs[index] = err
			}
		}(idx, u)
	}

	wg.Wait()

	for _, buildErr := range setupErrs {
		if buildErr == nil {
			continue
		}
		taskErr := buildUnitErrorToTaskError(buildErr)
		if responder, ok := validReq.(SetupFailureResponder); ok {
			responder.SendSetupFailure(id, taskErr, sendResult)
		} else {
			sendResult(ResultMessage{Result: nil, Err: taskErr})
		}
		return
	}

	// execute main job
	validReq.RunAction(handleCtx, id, sendResult)
}

// buildUnitErrorToTaskError converts a build failure into a TaskError:
// COMPILE_ERROR at info level for a user error, otherwise SERVER_ERROR at
// error level.
func buildUnitErrorToTaskError(be *build.BuildUnitError) *TaskError {
	level := logger.ERROR
	code := SERVER_ERROR
	if be.IsUserError {
		level = logger.INFO
		code = COMPILE_ERROR
	}
	return &TaskError{
		Handler: "runner",
		Code:    code,
		UserMsg: be.UserMsg,
		Level:   level,
		Err:     be,
	}
}
