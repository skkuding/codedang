package judge

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/skkuding/codedang/apps/iris/src/common/constants"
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

type fixture struct {
	task   *Task
	reader *fakeReader
	sb     *fakeSandbox
	lg     *fakeLogger
	rec    *recorder
}

func newFixture(req *JudgeRequest, tcs []loader.ElementOut, run func(int, sandbox.RunRequest, []byte) (sandbox.RunResult, error)) *fixture {
	f := &fixture{
		reader: &fakeReader{tc: testcase.Testcase{Elements: tcs}},
		sb:     &fakeSandbox{runFn: run},
		lg:     &fakeLogger{},
		rec:    &recorder{},
	}
	f.task = &Task{
		req:        req,
		tcFilter:   testcase.ALL,
		buildUnits: []*build.BuildUnit{{Name: "default", Dir: "unit-dir", ParsedLang: sandbox.C}},
		tcManager:  f.reader,
		sandbox:    f.sb,
		logger:     f.lg,
		tracer:     noop.NewTracerProvider().Tracer("test"),
	}
	return f
}

func baseReq() *JudgeRequest {
	return &JudgeRequest{Code: "x", Language: "C", ProblemId: 7, TimeLimit: 1000, MemoryLimit: 128}
}

func cases(n int) []loader.ElementOut {
	out := make([]loader.ElementOut, n)
	for i := range out {
		out[i] = loader.ElementOut{Id: i + 1, In: "in" + strconv.Itoa(i+1), Out: "ok"}
	}
	return out
}

func (f *fixture) run(ctx context.Context) {
	f.task.RunAction(ctx, "42", f.rec.send)
}

type caseVerdict struct {
	testcaseID int
	code       handler.ResultCode
}

// assertVerdicts checks the testcase ids and verdicts, in order, of both the
// individually sent responses and the aggregated submission.
func assertVerdicts(t *testing.T, rec *recorder, want []caseVerdict) {
	t.Helper()
	var sent, aggregated []caseVerdict
	for _, jr := range rec.judgeResponses(t) {
		sent = append(sent, caseVerdict{decodeResult(t, jr).TestcaseId, jr.JudgeResultCode})
	}
	for _, jr := range rec.submission(t).JudgeResults {
		aggregated = append(aggregated, caseVerdict{decodeResult(t, *jr).TestcaseId, jr.JudgeResultCode})
	}
	assert.Equal(t, want, sent, "individual responses")
	assert.Equal(t, want, aggregated, "aggregated submission")
}

func TestRunActionBuildUnitMissing(t *testing.T) {
	for name, units := range map[string][]*build.BuildUnit{"nil": nil, "empty": {}, "nil first": {nil}} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(baseReq(), cases(1), okRun("ok"))
			f.task.buildUnits = units
			f.run(context.Background())

			jrs := f.rec.judgeResponses(t)
			require.Len(t, jrs, 1)
			assert.Equal(t, handler.SERVER_ERROR, jrs[0].JudgeResultCode)
			assert.Empty(t, f.sb.reqs)
			assert.Equal(t, 0, f.reader.calls)
			assert.Len(t, f.rec.submission(t).JudgeResults, 1)
		})
	}
}

func TestRunActionTestcaseSource(t *testing.T) {
	t.Run("stored testcases are read with problem id and filter", func(t *testing.T) {
		hidden := cases(2)
		for i := range hidden {
			hidden[i].Hidden = true
		}
		f := newFixture(baseReq(), hidden, okRun("ok"))
		f.task.tcFilter = testcase.HIDDEN_ONLY
		f.run(context.Background())

		assert.Equal(t, 1, f.reader.calls)
		assert.Equal(t, "7", f.reader.problem)
		assert.Equal(t, testcase.HIDDEN_ONLY, f.reader.filter)
		assert.Equal(t, []string{"in1", "in2"}, f.sb.inputs)
		assert.Len(t, f.rec.submission(t).JudgeResults, 2)
	})

	t.Run("user testcases bypass the reader", func(t *testing.T) {
		req := baseReq()
		user := []loader.ElementOut{{Id: 100, In: "u-in", Out: "ok"}}
		req.UserTestcases = &user
		f := newFixture(req, cases(3), okRun("ok"))
		f.run(context.Background())

		assert.Equal(t, 0, f.reader.calls)
		assert.Equal(t, []string{"u-in"}, f.sb.inputs)
		jrs := f.rec.judgeResponses(t)
		require.Len(t, jrs, 1)
		assert.Equal(t, 100, decodeResult(t, jrs[0]).TestcaseId)
	})

	t.Run("empty user testcases run nothing", func(t *testing.T) {
		req := baseReq()
		req.UserTestcases = &[]loader.ElementOut{}
		f := newFixture(req, cases(3), okRun("ok"))
		f.run(context.Background())

		assert.Empty(t, f.sb.reqs)
		assert.Empty(t, f.rec.judgeResponses(t))
		assert.Empty(t, f.rec.submission(t).JudgeResults)
	})

	t.Run("reader error", func(t *testing.T) {
		f := newFixture(baseReq(), nil, okRun("ok"))
		f.reader.err = errors.New("s3 down")
		f.run(context.Background())

		jrs := f.rec.judgeResponses(t)
		require.Len(t, jrs, 1)
		assert.Equal(t, handler.TESTCASE_ERROR, jrs[0].JudgeResultCode)
		assert.Empty(t, f.sb.reqs)
		sub := f.rec.submission(t)
		require.Len(t, sub.JudgeResults, 1)
		assert.Equal(t, handler.TESTCASE_ERROR, sub.JudgeResults[0].JudgeResultCode)
	})
}

func TestRunActionVerdicts(t *testing.T) {
	tests := []struct {
		name string
		res  sandbox.RunResult
		want handler.ResultCode
	}{
		{"accepted", sandbox.RunResult{Output: []byte("ok\n")}, handler.ACCEPTED},
		{"wrong answer", sandbox.RunResult{Output: []byte("nope")}, handler.WRONG_ANSWER},
		{"cpu tle", sandbox.RunResult{ExecResult: sandbox.ExecResult{StatusCode: sandbox.CPU_TIME_LIMIT_EXCEEDED}}, handler.CPU_TIME_LIMIT_EXCEEDED},
		{"real tle", sandbox.RunResult{ExecResult: sandbox.ExecResult{StatusCode: sandbox.REAL_TIME_LIMIT_EXCEEDED}}, handler.REAL_TIME_LIMIT_EXCEEDED},
		{"mle", sandbox.RunResult{ExecResult: sandbox.ExecResult{StatusCode: sandbox.MEMORY_LIMIT_EXCEEDED}}, handler.MEMORY_LIMIT_EXCEEDED},
		{"runtime error", sandbox.RunResult{ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUNTIME_ERROR}}, handler.RUNTIME_ERROR},
		{"segfault status", sandbox.RunResult{ExecResult: sandbox.ExecResult{StatusCode: sandbox.SEGMENTATION_FAULT_ERROR}}, handler.SEGMENTATION_FAULT_ERROR},
		{"server error", sandbox.RunResult{ExecResult: sandbox.ExecResult{StatusCode: sandbox.SERVER_ERROR}}, handler.SERVER_ERROR},
		{"signal 11 is promoted to segfault", sandbox.RunResult{ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUNTIME_ERROR, Signal: 11}}, handler.SEGMENTATION_FAULT_ERROR},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tt.res.ExecResult.CpuTime = 11
			f := newFixture(baseReq(), cases(1), func(int, sandbox.RunRequest, []byte) (sandbox.RunResult, error) { return tt.res, nil })
			f.run(context.Background())

			jrs := f.rec.judgeResponses(t)
			require.Len(t, jrs, 1)
			assert.Equal(t, tt.want, jrs[0].JudgeResultCode)
			res := decodeResult(t, jrs[0])
			assert.Equal(t, 1, res.TestcaseId)
			assert.Equal(t, 11, res.CpuTime)
			assert.Equal(t, string(tt.res.Output), res.Output)
			assert.Equal(t, tt.want, f.rec.submission(t).JudgeResults[0].JudgeResultCode)
		})
	}
}

func TestRunActionPassesRunRequest(t *testing.T) {
	req := baseReq()
	f := newFixture(req, cases(2), okRun("ok"))
	f.run(context.Background())

	require.Len(t, f.sb.reqs, 2)
	for i, r := range f.sb.reqs {
		assert.Equal(t, i, r.Order)
		assert.Equal(t, req.TimeLimit, r.TimeLimit)
		assert.Equal(t, req.MemoryLimit, r.MemoryLimit)
		assert.Equal(t, "unit-dir", r.Dir)
		assert.Equal(t, sandbox.C, r.Language)
	}
}

func TestRunActionOutputLimit(t *testing.T) {
	prefix := strings.Repeat("a", constants.MAX_OUTPUT)
	long := prefix + "TAIL"

	t.Run("sent output is truncated but grading sees the full output", func(t *testing.T) {
		// The expected output equals the truncated prefix, so only grading the full
		// output yields WRONG_ANSWER; grading the truncated copy would be ACCEPTED.
		tcs := []loader.ElementOut{{Id: 1, In: "in", Out: prefix}}
		f := newFixture(baseReq(), tcs, okRun(long))
		f.run(context.Background())

		jrs := f.rec.judgeResponses(t)
		require.Len(t, jrs, 1)
		assert.Equal(t, handler.WRONG_ANSWER, jrs[0].JudgeResultCode)
		assert.Equal(t, prefix, decodeResult(t, jrs[0]).Output)
		f.rec.submission(t)
	})

	t.Run("output of exactly MAX_OUTPUT is not truncated", func(t *testing.T) {
		tcs := []loader.ElementOut{{Id: 1, In: "in", Out: prefix}}
		f := newFixture(baseReq(), tcs, okRun(prefix))
		f.run(context.Background())

		jrs := f.rec.judgeResponses(t)
		require.Len(t, jrs, 1)
		assert.Equal(t, handler.ACCEPTED, jrs[0].JudgeResultCode)
		assert.Equal(t, prefix, decodeResult(t, jrs[0]).Output)
	})
}

func TestRunActionSandboxError(t *testing.T) {
	failWith := func(res sandbox.RunResult) func(int, sandbox.RunRequest, []byte) (sandbox.RunResult, error) {
		return func(int, sandbox.RunRequest, []byte) (sandbox.RunResult, error) {
			return res, errors.New("exec failed")
		}
	}
	stopReq := func() *JudgeRequest {
		r := baseReq()
		r.StopOnNotAccepted = true
		return r
	}

	// The real judger runner returns an empty RunResult with the error when it
	// cannot prepare or start the run, so ExecResult is the zero value.
	t.Run("empty result with error", func(t *testing.T) {
		f := newFixture(stopReq(), cases(2), failWith(sandbox.RunResult{}))
		f.run(context.Background())

		jrs := f.rec.judgeResponses(t)
		require.Len(t, jrs, 2, "StopOnNotAccepted does not stop")
		assert.Len(t, f.sb.reqs, 2)
		for _, jr := range jrs {
			res := decodeResult(t, jr)
			assert.Empty(t, res.Error)
			assert.Empty(t, res.Output)
			// Characterization of a known bug (see PR body): the zero ExecResult has
			// StatusCode RUN_SUCCESS, so the failed run is reported as ACCEPTED.
			assert.Equal(t, handler.ACCEPTED, jr.JudgeResultCode)
		}
		require.Len(t, f.lg.byLevel(logger.ERROR), 2)
		assert.Contains(t, f.lg.byLevel(logger.ERROR)[0], "Error while running sandbox: exec failed")
		f.rec.submission(t)
	})

	// The runner keeps the ExecResult it already has when a later step fails.
	t.Run("non-success status with error", func(t *testing.T) {
		res := sandbox.RunResult{ErrOutput: []byte("stderr"), ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUNTIME_ERROR, ExitCode: 1}}
		f := newFixture(stopReq(), cases(2), failWith(res))
		f.run(context.Background())

		jrs := f.rec.judgeResponses(t)
		require.Len(t, jrs, 2)
		assert.Len(t, f.sb.reqs, 1, "StopOnNotAccepted stops after the failure")
		assert.Equal(t, handler.RUNTIME_ERROR, jrs[0].JudgeResultCode)
		assert.Equal(t, "stderr", decodeResult(t, jrs[0]).Error)
		assert.Equal(t, handler.CANCELED, jrs[1].JudgeResultCode)
		f.rec.submission(t)
	})
}

func TestRunActionMarshalFailure(t *testing.T) {
	t.Run("judgeTestcase", func(t *testing.T) {
		f := newFixture(baseReq(), []loader.ElementOut{{Id: marshalFailID, In: "in", Out: "ok"}}, okRun("ok"))
		f.run(context.Background())

		jrs := f.rec.judgeResponses(t)
		require.Len(t, jrs, 1)
		assert.Equal(t, handler.SERVER_ERROR, jrs[0].JudgeResultCode)
		assert.JSONEq(t, "null", string(jrs[0].JudgeResult))
		f.rec.submission(t)
	})

	t.Run("sendCancelResult", func(t *testing.T) {
		req := baseReq()
		req.StopOnNotAccepted = true
		tcs := []loader.ElementOut{{Id: 1, In: "in", Out: "ok"}, {Id: marshalFailID, In: "in", Out: "ok"}}
		f := newFixture(req, tcs, okRun("bad"))
		f.run(context.Background())

		jrs := f.rec.judgeResponses(t)
		require.Len(t, jrs, 2)
		assert.Equal(t, handler.WRONG_ANSWER, jrs[0].JudgeResultCode)
		assert.Equal(t, handler.SERVER_ERROR, jrs[1].JudgeResultCode)
		assert.JSONEq(t, "null", string(jrs[1].JudgeResult))
		f.rec.submission(t)
	})
}

func TestRunActionCgroupCleanup(t *testing.T) {
	t.Run("removes the cgroup directory", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "cg")
		f := newFixture(baseReq(), cases(1), func(int, sandbox.RunRequest, []byte) (sandbox.RunResult, error) {
			require.NoError(t, mkdirAll(filepath.Join(dir, "child")))
			return sandbox.RunResult{Output: []byte("ok"), ExecResult: sandbox.ExecResult{CgroupPath: dir}}, nil
		})
		f.run(context.Background())

		assert.NoDirExists(t, dir)
		assert.Empty(t, f.lg.byLevel(logger.WARN))
	})

	t.Run("cleanup also runs when the sandbox fails", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "cg")
		require.NoError(t, mkdirAll(dir))
		f := newFixture(baseReq(), cases(1), func(int, sandbox.RunRequest, []byte) (sandbox.RunResult, error) {
			return sandbox.RunResult{ExecResult: sandbox.ExecResult{CgroupPath: dir}}, errors.New("x")
		})
		f.run(context.Background())

		assert.NoDirExists(t, dir)
	})

	t.Run("RemoveAll failure only logs a warning", func(t *testing.T) {
		// A path containing NUL makes os.RemoveAll fail on every platform.
		bad := "cg\x00bad"
		f := newFixture(baseReq(), cases(1), func(int, sandbox.RunRequest, []byte) (sandbox.RunResult, error) {
			return sandbox.RunResult{Output: []byte("ok"), ExecResult: sandbox.ExecResult{CgroupPath: bad}}, nil
		})
		f.run(context.Background())

		warns := f.lg.byLevel(logger.WARN)
		require.Len(t, warns, 1)
		assert.Contains(t, warns[0], "failed to clean up run cgroup dir")
		jrs := f.rec.judgeResponses(t)
		require.Len(t, jrs, 1)
		assert.Equal(t, handler.ACCEPTED, jrs[0].JudgeResultCode)
	})
}

func TestRunActionStopOnNotAccepted(t *testing.T) {
	failCall := func(failing int) func(int, sandbox.RunRequest, []byte) (sandbox.RunResult, error) {
		return func(call int, _ sandbox.RunRequest, _ []byte) (sandbox.RunResult, error) {
			if call == failing {
				return sandbox.RunResult{Output: []byte("bad")}, nil
			}
			return sandbox.RunResult{Output: []byte("ok")}, nil
		}
	}
	failFirst := failCall(0)

	t.Run("remaining cases are canceled", func(t *testing.T) {
		req := baseReq()
		req.StopOnNotAccepted = true
		f := newFixture(req, cases(4), failFirst)
		f.run(context.Background())

		assert.Len(t, f.sb.reqs, 1)
		jrs := f.rec.judgeResponses(t)
		require.Len(t, jrs, 4)
		assert.Equal(t, handler.WRONG_ANSWER, jrs[0].JudgeResultCode)
		for i, jr := range jrs[1:] {
			assert.Equal(t, handler.CANCELED, jr.JudgeResultCode)
			res := decodeResult(t, jr)
			assert.Equal(t, i+2, res.TestcaseId)
			assert.Equal(t, "Execution canceled due to previous test case failure", res.Error)
		}
		assert.Len(t, f.rec.submission(t).JudgeResults, 4)
	})

	t.Run("failure after an accepted case cancels only the cases after it", func(t *testing.T) {
		req := baseReq()
		req.StopOnNotAccepted = true
		f := newFixture(req, cases(3), failCall(1))
		f.run(context.Background())

		assert.Equal(t, []string{"in1", "in2"}, f.sb.inputs)
		assertVerdicts(t, f.rec, []caseVerdict{
			{1, handler.ACCEPTED},
			{2, handler.WRONG_ANSWER},
			{3, handler.CANCELED},
		})
	})

	t.Run("failure on the last of several cases cancels nothing", func(t *testing.T) {
		req := baseReq()
		req.StopOnNotAccepted = true
		f := newFixture(req, cases(3), failCall(2))
		f.run(context.Background())

		assert.Equal(t, []string{"in1", "in2", "in3"}, f.sb.inputs)
		assertVerdicts(t, f.rec, []caseVerdict{
			{1, handler.ACCEPTED},
			{2, handler.ACCEPTED},
			{3, handler.WRONG_ANSWER},
		})
	})

	t.Run("accepted cases continue", func(t *testing.T) {
		req := baseReq()
		req.StopOnNotAccepted = true
		f := newFixture(req, cases(3), okRun("ok"))
		f.run(context.Background())

		assert.Len(t, f.sb.reqs, 3)
	})

	t.Run("without the flag all cases run", func(t *testing.T) {
		f := newFixture(baseReq(), cases(3), failFirst)
		f.run(context.Background())

		assert.Len(t, f.sb.reqs, 3)
		assert.Len(t, f.rec.judgeResponses(t), 3)
	})
}

func TestRunActionContextCancel(t *testing.T) {
	t.Run("before the loop", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		f := newFixture(baseReq(), cases(2), okRun("ok"))
		f.reader.onCalled = cancel
		f.run(ctx)

		assert.Empty(t, f.sb.reqs)
		jrs := f.rec.judgeResponses(t)
		require.Len(t, jrs, 1)
		assert.Equal(t, handler.CANCELED, jrs[0].JudgeResultCode)
		assert.Len(t, f.rec.submission(t).JudgeResults, 1)
	})

	t.Run("after a testcase finished", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		f := newFixture(baseReq(), cases(3), func(int, sandbox.RunRequest, []byte) (sandbox.RunResult, error) {
			cancel()
			return sandbox.RunResult{Output: []byte("ok")}, nil
		})
		f.run(ctx)

		assert.Len(t, f.sb.reqs, 1)
		// The finished case is still reported; no cancel messages follow it.
		jrs := f.rec.judgeResponses(t)
		require.Len(t, jrs, 1)
		assert.Equal(t, handler.ACCEPTED, jrs[0].JudgeResultCode)
		assert.Len(t, f.rec.submission(t).JudgeResults, 1)
	})
}

func TestJudgeTestcaseCanceledContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	f := newFixture(baseReq(), cases(1), okRun("ok"))
	var sent []handler.ResultMessage

	code := f.task.judgeTestcase(ctx, 0, baseReq(), cases(1)[0], func(m handler.ResultMessage) { sent = append(sent, m) })

	assert.Equal(t, handler.CANCELED, code)
	assert.Empty(t, sent)
	assert.Empty(t, f.sb.reqs)
}

func TestJudgeResultJSONShape(t *testing.T) {
	data, err := json.Marshal(JudgeResult{TestcaseId: 1, CpuTime: 2})
	require.NoError(t, err)
	assert.JSONEq(t, `{"testcaseId":1,"output":"","cpuTime":2,"realTime":0,"memory":0,"signal":0,"exitCode":0,"errorCode":0,"error":""}`, string(data))
}
