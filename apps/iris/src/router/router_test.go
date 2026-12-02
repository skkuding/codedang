package router

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"sync"
	"testing"

	"github.com/skkuding/codedang/apps/iris/src/common/constants"
	"github.com/skkuding/codedang/apps/iris/src/common/taskerror"
	"github.com/skkuding/codedang/apps/iris/src/handler"
	"github.com/skkuding/codedang/apps/iris/src/handler/generate"
	"github.com/skkuding/codedang/apps/iris/src/handler/judge"
	"github.com/skkuding/codedang/apps/iris/src/handler/run"
	"github.com/skkuding/codedang/apps/iris/src/handler/validate"
	"github.com/skkuding/codedang/apps/iris/src/loader"
	"github.com/skkuding/codedang/apps/iris/src/router/response"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox/judger"
	"github.com/skkuding/codedang/apps/iris/src/service/testcase"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/trace/noop"
)

type routerStubLogger struct {
	mu   sync.Mutex
	logs []struct {
		level logger.Level
		msg   string
	}
}

func (l *routerStubLogger) Log(level logger.Level, msg string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.logs = append(l.logs, struct {
		level logger.Level
		msg   string
	}{level: level, msg: msg})
}

func (l *routerStubLogger) LogWithContext(level logger.Level, msg string, _ context.Context) {
	l.Log(level, msg)
}

func (*routerStubLogger) Panic(_ string) {}

type routerStubFileManager struct {
	baseDir string
}

func (*routerStubFileManager) CreateDir(string) error          { return nil }
func (*routerStubFileManager) RemoveDir(string) error          { return nil }
func (*routerStubFileManager) CreateFile(string, string) error { return nil }
func (*routerStubFileManager) ReadFile(string) ([]byte, error) { return nil, nil }
func (f *routerStubFileManager) MakeFilePath(dir, name string) *bytes.Buffer {
	return bytes.NewBufferString(filepath.Join(f.baseDir, dir, name))
}

type routerStubSandbox struct {
	compileResult sandbox.CompileResult
	runResult     sandbox.RunResult
}

func (s *routerStubSandbox) Run(sandbox.RunRequest, []byte) (sandbox.RunResult, error) {
	return s.runResult, nil
}

func (s *routerStubSandbox) Compile(sandbox.CompileRequest) (sandbox.CompileResult, error) {
	return s.compileResult, nil
}

func (*routerStubSandbox) GetConfig(sandbox.Language) (judger.JudgerConfig, error) {
	return judger.JudgerConfig{}, nil
}

func (*routerStubSandbox) MakeSrcPath(dir string, _ sandbox.Language) (string, error) {
	return filepath.Join(dir, "main.c"), nil
}

func (*routerStubSandbox) ToCompileExecArgs(string, sandbox.Language) (judger.ExecArgs, error) {
	return judger.ExecArgs{}, nil
}

func (*routerStubSandbox) ToRunExecArgs(string, sandbox.Language, int, sandbox.Limit, bool, int, int, []string) (judger.ExecArgs, error) {
	return judger.ExecArgs{}, nil
}

type routerStubTCReader struct {
	tc  testcase.Testcase
	err error
}

func (r *routerStubTCReader) GetTestcase(context.Context, string, testcase.TestcaseFilterCode) (testcase.Testcase, error) {
	return r.tc, r.err
}

func (r *routerStubTCReader) SaveTestcase(context.Context, string, bool, []loader.ElementIn) error {
	return nil
}

func newTestRouter(t *testing.T, sb *routerStubSandbox, tcManager testcase.TestcaseManager, log *routerStubLogger) Router {
	t.Helper()
	tracer := noop.NewTracerProvider().Tracer("test")
	fm := &routerStubFileManager{baseDir: t.TempDir()}
	runner := handler.NewTaskRunner(sb, fm, log, tracer)
	return NewRouter(
		runner,
		judge.NewFactory(tcManager, sb, log, tracer),
		run.NewFactory(tcManager, sb, log, tracer),
		generate.NewFactory(tcManager, sb, log),
		validate.NewFactory(tcManager, sb, log),
		log,
		tracer,
	)
}

func TestIsSubmissionTask(t *testing.T) {
	t.Parallel()

	ok, msgType := isSubmissionTask(constants.Run)
	assert.True(t, ok)
	assert.Equal(t, constants.RunSubmission, msgType)

	ok, msgType = isSubmissionTask(constants.UserTestCase)
	assert.True(t, ok)
	assert.Equal(t, constants.RunSubmission, msgType)

	ok, msgType = isSubmissionTask(constants.Judge)
	assert.True(t, ok)
	assert.Equal(t, constants.Submission, msgType)

	ok, msgType = isSubmissionTask(constants.SpecialJudge)
	assert.True(t, ok)
	assert.Equal(t, constants.Submission, msgType)

	ok, msgType = isSubmissionTask(constants.Generate)
	assert.False(t, ok)
	assert.Equal(t, constants.Generate, msgType)
}

func TestRouterRoute(t *testing.T) {
	t.Run("unsupported path logs error and sends nothing", func(t *testing.T) {
		t.Parallel()
		log := &routerStubLogger{}
		r := newTestRouter(t, &routerStubSandbox{}, &routerStubTCReader{}, log)
		out := make(chan response.Response, 4)

		r.Route(constants.MessageType("unknown"), "1", []byte(`{}`), out, context.Background())

		assert.Empty(t, out)
		assert.NotEmpty(t, log.logs)
	})

	t.Run("check path returns not implemented error response", func(t *testing.T) {
		t.Parallel()
		log := &routerStubLogger{}
		r := newTestRouter(t, &routerStubSandbox{}, &routerStubTCReader{}, log)
		out := make(chan response.Response, 4)

		r.Route(constants.Check, "2", []byte(`{"problemId":10}`), out, context.Background())

		require.Len(t, out, 1)
		msg := <-out
		assert.Equal(t, constants.Check, msg.Type)
		var checkResp struct {
			ProblemID  int                  `json:"problemId"`
			ToolType   string               `json:"toolType"`
			ResultCode taskerror.ResultCode `json:"resultCode"`
			Error      string               `json:"error"`
		}
		require.NoError(t, json.Unmarshal(msg.Message, &checkResp))
		assert.Equal(t, 10, checkResp.ProblemID)
		assert.Equal(t, "checker", checkResp.ToolType)
		assert.Equal(t, taskerror.SERVER_ERROR, checkResp.ResultCode)
		assert.Equal(t, "Internal server error", checkResp.Error)
	})

	t.Run("judge factory creation error emits judge error and submission summary", func(t *testing.T) {
		t.Parallel()
		log := &routerStubLogger{}
		r := newTestRouter(t, &routerStubSandbox{}, &routerStubTCReader{}, log)
		out := make(chan response.Response, 4)

		r.Route(constants.Judge, "42", []byte(`{bad-json`), out, context.Background())

		require.Len(t, out, 2)
		first := <-out
		assert.Equal(t, constants.Judge, first.Type)
		var judgeResp response.JudgeResponse
		require.NoError(t, json.Unmarshal(first.Message, &judgeResp))
		assert.Equal(t, 42, judgeResp.SubmissionId)
		assert.Equal(t, taskerror.SERVER_ERROR, judgeResp.JudgeResultCode)

		second := <-out
		assert.Equal(t, constants.Submission, second.Type)
		var subResp response.SubmissionResponse
		require.NoError(t, json.Unmarshal(second.Message, &subResp))
		assert.Equal(t, 42, subResp.SubmissionId)
		require.Len(t, subResp.JudgeResults, 1)
	})

	t.Run("run factory creation error emits run error and runSubmission summary", func(t *testing.T) {
		t.Parallel()
		log := &routerStubLogger{}
		r := newTestRouter(t, &routerStubSandbox{}, &routerStubTCReader{}, log)
		out := make(chan response.Response, 4)

		r.Route(constants.Run, "43", []byte(`{}`), out, context.Background())

		require.Len(t, out, 2)
		first := <-out
		assert.Equal(t, constants.Run, first.Type)
		second := <-out
		assert.Equal(t, constants.RunSubmission, second.Type)
	})

	t.Run("generate and validate invalid metadata warn and return single error response", func(t *testing.T) {
		t.Parallel()
		for _, path := range []constants.MessageType{constants.Generate, constants.Validate} {
			log := &routerStubLogger{}
			r := newTestRouter(t, &routerStubSandbox{}, &routerStubTCReader{}, log)
			out := make(chan response.Response, 4)

			r.Route(path, "44", []byte(`{bad-json`), out, context.Background())

			require.Len(t, out, 1)
			msg := <-out
			assert.Equal(t, path, msg.Type)
		}
	})

	t.Run("successful judge route executes task and emits judge and submission responses", func(t *testing.T) {
		t.Parallel()
		sb := &routerStubSandbox{
			compileResult: sandbox.CompileResult{
				ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUN_SUCCESS},
			},
			runResult: sandbox.RunResult{
				Output:     []byte("3\n"),
				ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUN_SUCCESS},
			},
		}
		tcReader := &routerStubTCReader{
			tc: testcase.Testcase{
				Elements: []loader.ElementOut{{Id: 1, In: "1 2\n", Out: "3\n"}},
			},
		}
		log := &routerStubLogger{}
		r := newTestRouter(t, sb, tcReader, log)
		out := make(chan response.Response, 4)

		payload := []byte(`{"code":"int main(){}","language":"C","problemId":1,"timeLimit":1000,"memoryLimit":128}`)
		r.Route(constants.Judge, "100", payload, out, context.Background())

		require.Len(t, out, 2)
		first := <-out
		assert.Equal(t, constants.Judge, first.Type)
		var judgeResp response.JudgeResponse
		require.NoError(t, json.Unmarshal(first.Message, &judgeResp))
		assert.Equal(t, taskerror.ACCEPTED, judgeResp.JudgeResultCode)

		second := <-out
		assert.Equal(t, constants.Submission, second.Type)
		var subResp response.SubmissionResponse
		require.NoError(t, json.Unmarshal(second.Message, &subResp))
		assert.Equal(t, 100, subResp.SubmissionId)
		require.Len(t, subResp.JudgeResults, 1)
	})

	t.Run("errHandle logs TaskError at its own level and plain error at ERROR level", func(t *testing.T) {
		t.Parallel()
		log := &routerStubLogger{}
		r := &router{logger: log}

		r.errHandle(nil)
		assert.Empty(t, log.logs)

		r.errHandle(handler.NewTaskError("judge", handler.WRONG_ANSWER, logger.INFO, errors.New("mismatch")))
		r.errHandle(errors.New("plain failure"))

		require.Len(t, log.logs, 2)
		assert.Equal(t, logger.INFO, log.logs[0].level)
		assert.Equal(t, logger.ERROR, log.logs[1].level)
		assert.Contains(t, log.logs[1].msg, "router: plain failure")
	})
}
