package judge

import (
	"encoding/json"
	"testing"

	"github.com/skkuding/codedang/apps/iris/src/handler"
	"github.com/skkuding/codedang/apps/iris/src/loader"
	"github.com/skkuding/codedang/apps/iris/src/service/build"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/skkuding/codedang/apps/iris/src/service/testcase"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/trace/noop"
)

func validJSON(t *testing.T, mutate func(*JudgeRequest)) []byte {
	t.Helper()
	req := JudgeRequest{Code: "int main(){}", Language: "C", ProblemId: 7, TimeLimit: 1000, MemoryLimit: 128}
	if mutate != nil {
		mutate(&req)
	}
	data, err := json.Marshal(req)
	require.NoError(t, err)
	return data
}

func requireTaskError(t *testing.T, err error, code handler.ResultCode) {
	t.Helper()
	var taskErr *handler.TaskError
	require.ErrorAs(t, err, &taskErr)
	assert.Equal(t, "judge", taskErr.Handler)
	assert.Equal(t, code, taskErr.Code)
	assert.Equal(t, logger.ERROR, taskErr.Level)
}

func TestNewFactory(t *testing.T) {
	reader := &fakeReader{}
	sb := &fakeSandbox{}
	lg := &fakeLogger{}
	tracer := noop.NewTracerProvider().Tracer("test")

	f := NewFactory(reader, sb, lg, tracer)

	require.NotNil(t, f)
	assert.Same(t, reader, f.tcManager)
	assert.Same(t, sb, f.sandbox)
	assert.Same(t, lg, f.logger)
	assert.Equal(t, tracer, f.tracer)
}

func TestFactoryCreate(t *testing.T) {
	newFactory := func() (*Factory, *fakeReader, *fakeSandbox, *fakeLogger) {
		reader, sb, lg := &fakeReader{}, &fakeSandbox{}, &fakeLogger{}
		return NewFactory(reader, sb, lg, noop.NewTracerProvider().Tracer("test")), reader, sb, lg
	}

	t.Run("unmarshal failure", func(t *testing.T) {
		f, _, _, _ := newFactory()
		task, err := f.Create("judge", []byte("{not json"))

		assert.Nil(t, task)
		require.Error(t, err)
		requireTaskError(t, err, handler.SERVER_ERROR)
		assert.Contains(t, err.Error(), "unmarshal failed")
	})

	t.Run("validation failure", func(t *testing.T) {
		f, _, _, _ := newFactory()
		task, err := f.Create("judge", validJSON(t, func(r *JudgeRequest) { r.Language = "Brainfuck" }))

		assert.Nil(t, task)
		require.Error(t, err)
		requireTaskError(t, err, handler.SERVER_ERROR)
		assert.Contains(t, err.Error(), "validation failed")
		assert.Contains(t, err.Error(), "unsupported language: Brainfuck")
	})

	tests := []struct {
		name       string
		mutate     func(*JudgeRequest)
		wantFilter testcase.TestcaseFilterCode
	}{
		{"default filter is ALL", nil, testcase.ALL},
		{"judgeOnlyHiddenTestcases selects HIDDEN_ONLY", func(r *JudgeRequest) { r.JudgeOnlyHiddenTestcases = true }, testcase.HIDDEN_ONLY},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f, reader, sb, lg := newFactory()
			task, err := f.Create("judge", validJSON(t, tt.mutate))

			require.NoError(t, err)
			jt, ok := task.(*Task)
			require.True(t, ok)
			assert.Equal(t, tt.wantFilter, jt.tcFilter)
			assert.Equal(t, 7, jt.req.ProblemId)
			assert.Same(t, reader, jt.tcManager)
			assert.Same(t, sb, jt.sandbox)
			assert.Same(t, lg, jt.logger)
			assert.NotNil(t, jt.tracer)

			require.Len(t, jt.buildUnits, 1)
			assert.Equal(t, "default", jt.buildUnits[0].Name)
			assert.Equal(t, "int main(){}", jt.buildUnits[0].Code)
			assert.Equal(t, "C", jt.buildUnits[0].Language)
		})
	}

	// Raw JSON, because a marshal/unmarshal round trip would hide a renamed wire tag.
	const required = `"code":"int main(){}","language":"Cpp","problemId":31,"timeLimit":2500,"memoryLimit":512`
	base := JudgeRequest{Code: "int main(){}", Language: "Cpp", ProblemId: 31, TimeLimit: 2500, MemoryLimit: 512}
	with := func(mutate func(*JudgeRequest)) JudgeRequest {
		req := base
		mutate(&req)
		return req
	}

	requestTests := []struct {
		name string
		body string
		want JudgeRequest
	}{
		{
			"every optional field set",
			`{` + required + `,"userTestcases":[{"id":5,"in":"1 2","out":"3","hidden":true}],` +
				`"stopOnNotAccepted":true,"judgeOnlyHiddenTestcases":true,"containHiddenTestcases":true,"isInteractive":true}`,
			with(func(r *JudgeRequest) {
				r.UserTestcases = &[]loader.ElementOut{{Id: 5, In: "1 2", Out: "3", Hidden: true}}
				r.StopOnNotAccepted = true
				r.JudgeOnlyHiddenTestcases = true
				r.ContainHiddenTestcases = true
				r.IsInteractive = true
			}),
		},
		{"absent userTestcases stays nil", `{` + required + `}`, base},
		{
			"explicit empty userTestcases stays a non-nil empty slice",
			`{` + required + `,"userTestcases":[]}`,
			with(func(r *JudgeRequest) { r.UserTestcases = &[]loader.ElementOut{} }),
		},
	}
	for _, tt := range requestTests {
		t.Run(tt.name, func(t *testing.T) {
			f, _, _, _ := newFactory()
			task, err := f.Create("judge", []byte(tt.body))

			require.NoError(t, err)
			jt, ok := task.(*Task)
			require.True(t, ok)
			require.NotNil(t, jt.req)
			assert.Equal(t, tt.want, *jt.req)
		})
	}
}

func TestGetBuildUnits(t *testing.T) {
	t.Run("returns the units the factory built", func(t *testing.T) {
		f := NewFactory(&fakeReader{}, &fakeSandbox{}, &fakeLogger{}, noop.NewTracerProvider().Tracer("test"))
		task, err := f.Create("judge", validJSON(t, nil))
		require.NoError(t, err)

		units := task.GetBuildUnits()
		require.Len(t, units, 1)
		assert.Equal(t, "default", units[0].Name)
	})

	t.Run("nil and empty", func(t *testing.T) {
		assert.Nil(t, (&Task{}).GetBuildUnits())

		empty := (&Task{buildUnits: []*build.BuildUnit{}}).GetBuildUnits()
		assert.NotNil(t, empty)
		assert.Empty(t, empty)
	})
}

func TestGetDebugString(t *testing.T) {
	var nilTask *Task
	assert.Equal(t, "judge.Task<nil>", nilTask.GetDebugString())
	assert.Equal(t, "judge.Task{req:nil}", (&Task{}).GetDebugString())

	task := &Task{req: &JudgeRequest{ProblemId: 12, Language: "Cpp"}, tcFilter: testcase.HIDDEN_ONLY}
	assert.Equal(t, "judge.Task{problemId:12,language:Cpp,tcFilter:2}", task.GetDebugString())
}

func TestSetJudgeExecResult(t *testing.T) {
	res := JudgeResult{TestcaseId: 3, Output: "keep", Error: "keep"}
	res.SetJudgeExecResult(sandbox.ExecResult{
		CpuTime: 1, RealTime: 2, Memory: 3, Signal: 4, ExitCode: 5, ErrorCode: 6,
		StatusCode: sandbox.RUNTIME_ERROR, CgroupPath: "/ignored",
	})

	assert.Equal(t, JudgeResult{
		TestcaseId: 3, Output: "keep", Error: "keep",
		CpuTime: 1, RealTime: 2, Memory: 3, Signal: 4, ExitCode: 5, ErrorCode: 6,
	}, res)
}

func TestSendSetupFailure(t *testing.T) {
	rec := &recorder{}
	taskErr := handler.NewTaskError("judge", handler.COMPILE_ERROR, logger.INFO, assert.AnError)
	taskErr.UserMsg = "compile failed"

	(&Task{}).SendSetupFailure("42", taskErr, rec.send)

	jrs := rec.judgeResponses(t)
	require.Len(t, jrs, 1)
	assert.Equal(t, 42, jrs[0].SubmissionId)
	assert.Equal(t, handler.COMPILE_ERROR, jrs[0].JudgeResultCode)
	assert.Equal(t, "compile failed", jrs[0].Error)

	sub := rec.submission(t)
	assert.Equal(t, 42, sub.SubmissionId)
	require.Len(t, sub.JudgeResults, 1)
	assert.Equal(t, handler.COMPILE_ERROR, sub.JudgeResults[0].JudgeResultCode)
}

func TestSendCancelResult(t *testing.T) {
	var got []handler.ResultMessage
	(&Task{}).sendCancelResult(loader.ElementOut{Id: 9}, func(m handler.ResultMessage) { got = append(got, m) })

	require.Len(t, got, 1)
	var res JudgeResult
	require.NoError(t, json.Unmarshal(got[0].Result, &res))
	assert.Equal(t, JudgeResult{TestcaseId: 9, Error: "Execution canceled due to previous test case failure"}, res)
	assert.Equal(t, handler.CANCELED, handler.ExtractResultCode(got[0].Err))
}
