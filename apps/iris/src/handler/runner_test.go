package handler

import (
	"bytes"
	"context"
	"errors"
	"path/filepath"
	"sync"
	"testing"

	"github.com/skkuding/codedang/apps/iris/src/common/constants"
	"github.com/skkuding/codedang/apps/iris/src/service/build"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox/judger"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/trace/noop"
)

type runnerStubLogger struct {
	mu   sync.Mutex
	logs []struct {
		level logger.Level
		msg   string
	}
}

func (l *runnerStubLogger) Log(level logger.Level, msg string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.logs = append(l.logs, struct {
		level logger.Level
		msg   string
	}{level: level, msg: msg})
}

func (l *runnerStubLogger) LogWithContext(level logger.Level, msg string, _ context.Context) {
	l.Log(level, msg)
}

func (*runnerStubLogger) Panic(_ string) {}

type runnerStubFileManager struct {
	mu           sync.Mutex
	baseDir      string
	removedDirs  []string
	removeDirErr error
	createDirErr error
}

func (f *runnerStubFileManager) CreateDir(dir string) error {
	if f.createDirErr != nil {
		return f.createDirErr
	}
	return nil
}

func (f *runnerStubFileManager) RemoveDir(dir string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.removedDirs = append(f.removedDirs, dir)
	return f.removeDirErr
}

func (f *runnerStubFileManager) CreateFile(_ string, _ string) error {
	return nil
}

func (f *runnerStubFileManager) ReadFile(_ string) ([]byte, error) {
	return nil, nil
}

func (f *runnerStubFileManager) MakeFilePath(dir string, file string) *bytes.Buffer {
	return bytes.NewBufferString(filepath.Join(f.baseDir, dir, file))
}

type runnerStubSandbox struct {
	compileResult sandbox.CompileResult
	compileErr    error
}

func (*runnerStubSandbox) Run(sandbox.RunRequest, []byte) (sandbox.RunResult, error) {
	return sandbox.RunResult{}, nil
}

func (s *runnerStubSandbox) Compile(sandbox.CompileRequest) (sandbox.CompileResult, error) {
	return s.compileResult, s.compileErr
}

func (*runnerStubSandbox) GetConfig(sandbox.Language) (judger.JudgerConfig, error) {
	return judger.JudgerConfig{}, nil
}

func (*runnerStubSandbox) MakeSrcPath(dir string, _ sandbox.Language) (string, error) {
	return filepath.Join(dir, "main.c"), nil
}

func (*runnerStubSandbox) ToCompileExecArgs(string, sandbox.Language) (judger.ExecArgs, error) {
	return judger.ExecArgs{}, nil
}

func (*runnerStubSandbox) ToRunExecArgs(string, sandbox.Language, int, sandbox.Limit, bool, int, int, []string) (judger.ExecArgs, error) {
	return judger.ExecArgs{}, nil
}

type stubTask struct {
	units     []*build.BuildUnit
	runCalled bool
	runAction func(ctx context.Context, messageID string, send ResultSender)
}

func (t *stubTask) GetBuildUnits() []*build.BuildUnit { return t.units }
func (t *stubTask) GetDebugString() string            { return "stubTask" }
func (t *stubTask) RunAction(ctx context.Context, messageID string, send ResultSender) {
	t.runCalled = true
	if t.runAction != nil {
		t.runAction(ctx, messageID, send)
	}
}

type stubResponderTask struct {
	stubTask
	setupFailureCalled bool
	setupFailureID     string
	setupFailureErr    error
}

func (t *stubResponderTask) SendSetupFailure(messageID string, taskErr error, send ResultSender) {
	t.setupFailureCalled = true
	t.setupFailureID = messageID
	t.setupFailureErr = taskErr
	send(ResultMessage{Err: taskErr}, constants.Submission)
}

func TestTaskRunnerAccessors(t *testing.T) {
	t.Parallel()
	sb := &runnerStubSandbox{}
	fm := &runnerStubFileManager{}
	log := &runnerStubLogger{}
	tracer := noop.NewTracerProvider().Tracer("test")

	tr := NewTaskRunner(sb, fm, log, tracer)

	assert.Same(t, sb, tr.Sandbox())
	assert.Same(t, log, tr.Logger())
	assert.Equal(t, tracer, tr.Tracer())
}

func TestTaskRunnerRun(t *testing.T) {
	tracer := noop.NewTracerProvider().Tracer("test")

	t.Run("nil task sends server error", func(t *testing.T) {
		t.Parallel()
		tr := NewTaskRunner(&runnerStubSandbox{}, &runnerStubFileManager{}, &runnerStubLogger{}, tracer)
		var msgs []ResultMessage

		tr.Run(context.Background(), "1", nil, func(result ResultMessage, _ ...constants.MessageType) {
			msgs = append(msgs, result)
		})

		require.Len(t, msgs, 1)
		var taskErr *TaskError
		require.ErrorAs(t, msgs[0].Err, &taskErr)
		assert.Equal(t, SERVER_ERROR, taskErr.Code)
		assert.Contains(t, taskErr.Error(), "task must not be nil")
	})

	t.Run("runs task action and removes build directories on completion", func(t *testing.T) {
		fm := &runnerStubFileManager{baseDir: t.TempDir()}
		sb := &runnerStubSandbox{
			compileResult: sandbox.CompileResult{
				ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUN_SUCCESS},
			},
		}
		log := &runnerStubLogger{}
		tr := NewTaskRunner(sb, fm, log, tracer)

		unit := &build.BuildUnit{Name: "default", Code: "int main(){}", Language: string(sandbox.C)}
		task := &stubTask{
			units: []*build.BuildUnit{unit},
			runAction: func(_ context.Context, messageID string, send ResultSender) {
				assert.Equal(t, "42", messageID)
				send(ResultMessage{Result: []byte(`{"ok":true}`)})
			},
		}

		var msgs []ResultMessage
		tr.Run(context.Background(), "42", task, func(result ResultMessage, _ ...constants.MessageType) {
			msgs = append(msgs, result)
		})

		assert.True(t, task.runCalled)
		require.Len(t, msgs, 1)
		assert.Equal(t, `{"ok":true}`, string(msgs[0].Result))
		require.Len(t, fm.removedDirs, 1)
		assert.Equal(t, unit.Dir, fm.removedDirs[0])
	})

	t.Run("logs warn when RemoveDir fails during cleanup", func(t *testing.T) {
		fm := &runnerStubFileManager{
			baseDir:      t.TempDir(),
			removeDirErr: errors.New("permission denied"),
		}
		sb := &runnerStubSandbox{
			compileResult: sandbox.CompileResult{
				ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUN_SUCCESS},
			},
		}
		log := &runnerStubLogger{}
		tr := NewTaskRunner(sb, fm, log, tracer)

		task := &stubTask{
			units: []*build.BuildUnit{{Name: "default", Code: "int main(){}", Language: string(sandbox.C)}},
		}
		tr.Run(context.Background(), "7", task, func(ResultMessage, ...constants.MessageType) {})

		assert.True(t, task.runCalled)
		foundWarn := false
		for _, entry := range log.logs {
			if entry.level == logger.WARN && assert.Contains(t, entry.msg, "failed to remove build dir") {
				foundWarn = true
				break
			}
		}
		assert.True(t, foundWarn)
	})

	t.Run("nil build unit sends server error and skips RunAction", func(t *testing.T) {
		t.Parallel()
		tr := NewTaskRunner(&runnerStubSandbox{}, &runnerStubFileManager{}, &runnerStubLogger{}, tracer)
		task := &stubTask{units: []*build.BuildUnit{nil}}

		var msgs []ResultMessage
		tr.Run(context.Background(), "8", task, func(result ResultMessage, _ ...constants.MessageType) {
			msgs = append(msgs, result)
		})

		assert.False(t, task.runCalled)
		require.Len(t, msgs, 1)
		var taskErr *TaskError
		require.ErrorAs(t, msgs[0].Err, &taskErr)
		assert.Equal(t, SERVER_ERROR, taskErr.Code)
		assert.Equal(t, logger.ERROR, taskErr.Level)
		assert.Contains(t, taskErr.UserMsg, "nil build unit at index 0")
	})

	t.Run("user compile error delegates to SetupFailureResponder with COMPILE_ERROR", func(t *testing.T) {
		fm := &runnerStubFileManager{baseDir: t.TempDir()}
		sb := &runnerStubSandbox{
			compileResult: sandbox.CompileResult{
				ExecResult: sandbox.ExecResult{StatusCode: sandbox.COMPILE_ERROR},
				ErrOutput:  "expected ';' before '}'",
			},
		}
		tr := NewTaskRunner(sb, fm, &runnerStubLogger{}, tracer)
		task := &stubResponderTask{
			stubTask: stubTask{
				units: []*build.BuildUnit{{Name: "default", Code: "bad", Language: string(sandbox.C)}},
			},
		}

		var gotTypes []constants.MessageType
		tr.Run(context.Background(), "99", task, func(_ ResultMessage, messageType ...constants.MessageType) {
			gotTypes = append(gotTypes, messageType...)
		})

		assert.False(t, task.runCalled)
		assert.True(t, task.setupFailureCalled)
		assert.Equal(t, "99", task.setupFailureID)
		var taskErr *TaskError
		require.ErrorAs(t, task.setupFailureErr, &taskErr)
		assert.Equal(t, COMPILE_ERROR, taskErr.Code)
		assert.Equal(t, logger.INFO, taskErr.Level)
		assert.Equal(t, "expected ';' before '}' (default)", taskErr.UserMsg)
		assert.Equal(t, []constants.MessageType{constants.Submission}, gotTypes)
	})
}
