package judge

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"sync"
	"testing"

	"github.com/skkuding/codedang/apps/iris/src/common/constants"
	"github.com/skkuding/codedang/apps/iris/src/handler"
	"github.com/skkuding/codedang/apps/iris/src/router/response"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox/judger"
	"github.com/skkuding/codedang/apps/iris/src/service/testcase"
	"github.com/stretchr/testify/require"
)

// fakeSandbox is a sandbox.Sandbox whose Run is scripted by the test.
// Only Run is used by the judge handler; the other methods exist to satisfy the interface.
type fakeSandbox struct {
	mu     sync.Mutex
	runFn  func(call int, req sandbox.RunRequest, input []byte) (sandbox.RunResult, error)
	reqs   []sandbox.RunRequest
	inputs []string
}

var _ sandbox.Sandbox[judger.JudgerConfig, judger.ExecArgs] = (*fakeSandbox)(nil)

func (s *fakeSandbox) Run(req sandbox.RunRequest, input []byte) (sandbox.RunResult, error) {
	s.mu.Lock()
	call := len(s.reqs)
	s.reqs = append(s.reqs, req)
	s.inputs = append(s.inputs, string(input))
	s.mu.Unlock()
	return s.runFn(call, req, input)
}

func (s *fakeSandbox) Compile(sandbox.CompileRequest) (sandbox.CompileResult, error) {
	return sandbox.CompileResult{}, nil
}

func (s *fakeSandbox) GetConfig(sandbox.Language) (judger.JudgerConfig, error) {
	return judger.JudgerConfig{}, nil
}

func (s *fakeSandbox) MakeSrcPath(string, sandbox.Language) (string, error) { return "", nil }

func (s *fakeSandbox) ToCompileExecArgs(string, sandbox.Language) (judger.ExecArgs, error) {
	return judger.ExecArgs{}, nil
}

func (s *fakeSandbox) ToRunExecArgs(string, sandbox.Language, int, sandbox.Limit, bool, int, int, []string) (judger.ExecArgs, error) {
	return judger.ExecArgs{}, nil
}

// okRun returns a sandbox script that always succeeds with the given stdout.
func okRun(out string) func(int, sandbox.RunRequest, []byte) (sandbox.RunResult, error) {
	return func(int, sandbox.RunRequest, []byte) (sandbox.RunResult, error) {
		return sandbox.RunResult{Output: []byte(out), ExecResult: sandbox.ExecResult{StatusCode: sandbox.RUN_SUCCESS}}, nil
	}
}

type fakeReader struct {
	tc       testcase.Testcase
	err      error
	calls    int
	problem  string
	filter   testcase.TestcaseFilterCode
	onCalled func()
}

var _ testcase.TestcaseReader = (*fakeReader)(nil)

func (r *fakeReader) GetTestcase(_ context.Context, problemId string, filter testcase.TestcaseFilterCode) (testcase.Testcase, error) {
	r.calls++
	r.problem = problemId
	r.filter = filter
	if r.onCalled != nil {
		r.onCalled()
	}
	return r.tc, r.err
}

type logEntry struct {
	level logger.Level
	msg   string
}

type fakeLogger struct {
	mu      sync.Mutex
	entries []logEntry
}

var _ logger.Logger = (*fakeLogger)(nil)

func (l *fakeLogger) Log(level logger.Level, msg string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.entries = append(l.entries, logEntry{level, msg})
}

func (l *fakeLogger) Panic(msg string) { panic(msg) }

func (l *fakeLogger) LogWithContext(level logger.Level, msg string, _ context.Context) {
	l.Log(level, msg)
}

func (l *fakeLogger) byLevel(level logger.Level) []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []string
	for _, e := range l.entries {
		if e.level == level {
			out = append(out, e.msg)
		}
	}
	return out
}

type sentMessage struct {
	msg   handler.ResultMessage
	types []constants.MessageType
}

// recorder is a handler.ResultSender that stores everything it receives.
type recorder struct {
	mu   sync.Mutex
	sent []sentMessage
}

func (r *recorder) send(msg handler.ResultMessage, types ...constants.MessageType) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sent = append(r.sent, sentMessage{msg, types})
}

// judgeResponses decodes the per-testcase messages (those sent without a message type).
func (r *recorder) judgeResponses(t *testing.T) []response.JudgeResponse {
	t.Helper()
	var out []response.JudgeResponse
	for _, s := range r.sent {
		if len(s.types) != 0 {
			continue
		}
		var jr response.JudgeResponse
		require.NoError(t, json.Unmarshal(s.msg.EncodedResponse, &jr))
		out = append(out, jr)
	}
	return out
}

// submission decodes the single Submission message and asserts it was sent exactly once, last.
func (r *recorder) submission(t *testing.T) response.SubmissionResponse {
	t.Helper()
	require.NotEmpty(t, r.sent)
	last := r.sent[len(r.sent)-1]
	require.Equal(t, []constants.MessageType{constants.Submission}, last.types)
	n := 0
	for _, s := range r.sent {
		if len(s.types) != 0 {
			n++
		}
	}
	require.Equal(t, 1, n, "exactly one submission message")
	var sr response.SubmissionResponse
	require.NoError(t, json.Unmarshal(last.msg.EncodedResponse, &sr))

	// The aggregate must carry the submission id and exactly the individually sent
	// results, in the same order.
	require.Equal(t, 42, sr.SubmissionId)
	jrs := r.judgeResponses(t)
	require.Len(t, sr.JudgeResults, len(jrs))
	for i := range jrs {
		require.Equal(t, 42, jrs[i].SubmissionId)
		require.Equal(t, jrs[i], *sr.JudgeResults[i], "aggregated result %d", i)
	}
	return sr
}

// decodeResult decodes the JudgeResult payload of one response.
func decodeResult(t *testing.T, jr response.JudgeResponse) JudgeResult {
	t.Helper()
	var res JudgeResult
	require.NoError(t, json.Unmarshal(jr.JudgeResult, &res))
	return res
}

func mkdirAll(path string) error { return os.MkdirAll(path, 0o755) }

// marshalFailID is a testcase id whose JudgeResult refuses to marshal.
// JudgeResult only holds ints and strings, so json.Marshal cannot fail in
// production; this test-only method injects the failure to reach the
// defensive error branches in judgeTestcase and sendCancelResult.
const marshalFailID = -1

type plainJudgeResult JudgeResult

func (r JudgeResult) MarshalJSON() ([]byte, error) {
	if r.TestcaseId == marshalFailID {
		return nil, errors.New("injected marshal failure")
	}
	return json.Marshal(plainJudgeResult(r))
}
