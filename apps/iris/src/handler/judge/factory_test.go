package judge

import (
	"context"
	"testing"

	"github.com/skkuding/codedang/apps/iris/src/handler"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox/judger"
	"github.com/skkuding/codedang/apps/iris/src/service/testcase"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/trace/noop"
)

type stubTestcaseReader struct {
	tc  testcase.Testcase
	err error

	called      bool
	lastProblem string
	lastFilter  testcase.TestcaseFilterCode
}

func (s *stubTestcaseReader) GetTestcase(_ context.Context, problemId string, filter testcase.TestcaseFilterCode) (testcase.Testcase, error) {
	s.called = true
	s.lastProblem = problemId
	s.lastFilter = filter
	return s.tc, s.err
}

type stubSandbox struct {
	runFn func(req sandbox.RunRequest, input []byte) (sandbox.RunResult, error)
}

func (s *stubSandbox) Run(req sandbox.RunRequest, input []byte) (sandbox.RunResult, error) {
	if s.runFn != nil {
		return s.runFn(req, input)
	}
	return sandbox.RunResult{}, nil
}

func (*stubSandbox) Compile(sandbox.CompileRequest) (sandbox.CompileResult, error) {
	return sandbox.CompileResult{}, nil
}

func (*stubSandbox) GetConfig(sandbox.Language) (judger.JudgerConfig, error) {
	return judger.JudgerConfig{}, nil
}

func (*stubSandbox) MakeSrcPath(string, sandbox.Language) (string, error) {
	return "", nil
}

func (*stubSandbox) ToCompileExecArgs(string, sandbox.Language) (judger.ExecArgs, error) {
	return judger.ExecArgs{}, nil
}

func (*stubSandbox) ToRunExecArgs(string, sandbox.Language, int, sandbox.Limit, bool, int, int, []string) (judger.ExecArgs, error) {
	return judger.ExecArgs{}, nil
}

type recordedLog struct {
	level logger.Level
	msg   string
}

type stubLogger struct {
	logs []recordedLog
}

func (l *stubLogger) Log(level logger.Level, msg string) {
	l.logs = append(l.logs, recordedLog{level: level, msg: msg})
}

func (l *stubLogger) LogWithContext(level logger.Level, msg string, _ context.Context) {
	l.logs = append(l.logs, recordedLog{level: level, msg: msg})
}

func (*stubLogger) Panic(_ string) {}

func TestFactoryCreate(t *testing.T) {
	tracer := noop.NewTracerProvider().Tracer("test")

	t.Run("returns server error on invalid json", func(t *testing.T) {
		t.Parallel()
		f := NewFactory(&stubTestcaseReader{}, &stubSandbox{}, &stubLogger{}, tracer)

		task, err := f.Create("judge", []byte("{invalid"))

		assert.Nil(t, task)
		var taskErr *handler.TaskError
		require.ErrorAs(t, err, &taskErr)
		assert.Equal(t, handler.SERVER_ERROR, taskErr.Code)
		assert.Equal(t, "judge", taskErr.Handler)
		assert.Contains(t, err.Error(), "unmarshal failed")
	})

	t.Run("returns server error on validation failure", func(t *testing.T) {
		t.Parallel()
		f := NewFactory(&stubTestcaseReader{}, &stubSandbox{}, &stubLogger{}, tracer)

		task, err := f.Create("judge", []byte(`{"code":"","language":"C","problemId":1,"timeLimit":1000,"memoryLimit":128}`))

		assert.Nil(t, task)
		var taskErr *handler.TaskError
		require.ErrorAs(t, err, &taskErr)
		assert.Equal(t, handler.SERVER_ERROR, taskErr.Code)
		assert.Contains(t, err.Error(), "validation failed")
	})

	t.Run("creates task with ALL testcase filter by default", func(t *testing.T) {
		t.Parallel()
		tcReader := &stubTestcaseReader{}
		sb := &stubSandbox{}
		log := &stubLogger{}
		f := NewFactory(tcReader, sb, log, tracer)

		payload := []byte(`{"code":"int main(){}","language":"C","problemId":42,"timeLimit":1000,"memoryLimit":256}`)
		rawTask, err := f.Create("judge", payload)

		require.NoError(t, err)
		task, ok := rawTask.(*Task)
		require.True(t, ok)
		assert.Equal(t, testcase.TestcaseFilterCode(testcase.ALL), task.tcFilter)
		assert.Equal(t, 42, task.req.ProblemId)
		assert.Same(t, tcReader, task.tcManager)
		assert.Same(t, sb, task.sandbox)
		assert.Same(t, log, task.logger)

		units := task.GetBuildUnits()
		require.Len(t, units, 1)
		assert.Equal(t, "default", units[0].Name)
		assert.Equal(t, "int main(){}", units[0].Code)
		assert.Equal(t, "C", units[0].Language)
	})

	t.Run("creates task with HIDDEN_ONLY testcase filter when requested", func(t *testing.T) {
		t.Parallel()
		f := NewFactory(&stubTestcaseReader{}, &stubSandbox{}, &stubLogger{}, tracer)

		payload := []byte(`{"code":"int main(){}","language":"Cpp","problemId":7,"timeLimit":2000,"memoryLimit":512,"judgeOnlyHiddenTestcases":true}`)
		rawTask, err := f.Create("judge", payload)

		require.NoError(t, err)
		task, ok := rawTask.(*Task)
		require.True(t, ok)
		assert.Equal(t, testcase.HIDDEN_ONLY, task.tcFilter)
	})
}
