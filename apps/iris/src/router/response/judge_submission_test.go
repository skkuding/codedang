package response

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/skkuding/codedang/apps/iris/src/common/constants"
	"github.com/skkuding/codedang/apps/iris/src/common/taskerror"
	"github.com/skkuding/codedang/apps/iris/src/common/taskresult"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type stubResponseLogger struct {
	levels []logger.Level
	msgs   []string
}

func (l *stubResponseLogger) Log(level logger.Level, msg string) {
	l.levels = append(l.levels, level)
	l.msgs = append(l.msgs, msg)
}

func (l *stubResponseLogger) LogWithContext(level logger.Level, msg string, _ context.Context) {
	l.Log(level, msg)
}

func (*stubResponseLogger) Panic(string) {}

type failingEncoder struct {
	failCount int
	calls     int
}

func (e *failingEncoder) Marshal(_ json.RawMessage, _ error) ([]byte, error) {
	e.calls++
	if e.calls <= e.failCount {
		return nil, errors.New("marshal boom")
	}
	return []byte(`{"fallback":true}`), nil
}

func (*failingEncoder) MessageType() constants.MessageType {
	return constants.Generate
}

func TestJudgeAndSubmissionResponse(t *testing.T) {
	t.Parallel()

	okResp := NewJudgeResponse("42", json.RawMessage(`{"testcaseId":1}`), nil)
	assert.Equal(t, 42, okResp.SubmissionId)
	assert.Equal(t, taskerror.ACCEPTED, okResp.JudgeResultCode)
	assert.Empty(t, okResp.Error)
	assert.JSONEq(t, `{"submissionId":42,"resultCode":0,"judgeResult":{"testcaseId":1},"error":""}`, string(okResp.Marshal()))

	errResp := NewJudgeResponse("42", nil, &taskerror.Error{
		Handler: "judge",
		Code:    taskerror.COMPILE_ERROR,
		UserMsg: "syntax error",
		Level:   logger.INFO,
		Err:     errors.New("syntax error"),
	})
	assert.Equal(t, taskerror.COMPILE_ERROR, errResp.JudgeResultCode)
	assert.Equal(t, "syntax error", errResp.Error)

	internalErrResp := NewJudgeResponse("42", nil, taskerror.New("judge", taskerror.SERVER_ERROR, logger.ERROR, errors.New("db down")))
	assert.Equal(t, taskerror.SERVER_ERROR, internalErrResp.JudgeResultCode)
	assert.Equal(t, "Internal server error", internalErrResp.Error)

	subResp := NewSubmissionResponse("42", []*JudgeResponse{okResp, errResp})
	assert.Equal(t, 42, subResp.SubmissionId)
	require.Len(t, subResp.JudgeResults, 2)
	var decoded SubmissionResponse
	require.NoError(t, json.Unmarshal(subResp.Marshal(), &decoded))
	assert.Equal(t, 42, decoded.SubmissionId)
	assert.Len(t, decoded.JudgeResults, 2)
}

func TestSenderSendAndDelivery(t *testing.T) {
	t.Run("supports judge, specialJudge, run, and userTestCase paths", func(t *testing.T) {
		t.Parallel()
		for _, path := range []constants.MessageType{
			constants.Judge,
			constants.SpecialJudge,
			constants.Run,
			constants.UserTestCase,
		} {
			out := make(chan Response, 1)
			sender, err := NewSender(context.Background(), out, path, "7", nil, &stubResponseLogger{})
			require.NoError(t, err)
			require.NotNil(t, sender)

			ok := sender.Send(taskresult.Message{Result: json.RawMessage(`{"testcaseId":1}`)})
			assert.True(t, ok)
			msg := <-out
			assert.Equal(t, path, msg.Type)
		}
	})

	t.Run("returns nil sender for unsupported path", func(t *testing.T) {
		t.Parallel()
		sender, err := NewSender(context.Background(), make(chan Response, 1), constants.MessageType("bad"), "1", nil, &stubResponseLogger{})
		assert.Nil(t, sender)
		assert.Error(t, err)
	})

	t.Run("uses encoded response and overrides response type when valid", func(t *testing.T) {
		t.Parallel()
		out := make(chan Response, 2)
		log := &stubResponseLogger{}
		sender, err := NewSender(context.Background(), out, constants.Judge, "9", nil, log)
		require.NoError(t, err)

		assert.True(t, sender.Send(taskresult.Message{EncodedResponse: []byte(`{"raw":1}`)}, constants.Submission))
		msg := <-out
		assert.Equal(t, constants.Submission, msg.Type)
		assert.Equal(t, `{"raw":1}`, string(msg.Message))

		assert.True(t, sender.Send(taskresult.Message{EncodedResponse: []byte(`{"raw":2}`)}, ""))
		msg = <-out
		assert.Equal(t, constants.Judge, msg.Type)
		assert.Contains(t, log.levels, logger.WARN)
	})

	t.Run("returns false when context is canceled before delivery", func(t *testing.T) {
		t.Parallel()
		ctx, cancel := context.WithCancel(context.Background())
		cancel()

		sender, err := NewSender(ctx, make(chan Response), constants.Judge, "1", nil, &stubResponseLogger{})
		require.NoError(t, err)
		assert.False(t, sender.Send(taskresult.Message{EncodedResponse: []byte(`{}`)}))
	})

	t.Run("uses fallback response when encoder marshal fails once, and returns false when fallback also fails", func(t *testing.T) {
		t.Parallel()
		out := make(chan Response, 1)
		log := &stubResponseLogger{}
		sender := &Sender{
			ctx:       context.Background(),
			out:       out,
			path:      constants.Generate,
			messageID: "11",
			encoder:   &failingEncoder{failCount: 1},
			logger:    log,
		}

		assert.True(t, sender.Send(taskresult.Message{}))
		msg := <-out
		assert.Equal(t, `{"fallback":true}`, string(msg.Message))
		assert.Equal(t, constants.Generate, msg.Type)

		senderAlwaysFails := &Sender{
			ctx:       context.Background(),
			out:       out,
			path:      constants.Generate,
			messageID: "12",
			encoder:   &failingEncoder{failCount: 2},
			logger:    log,
		}
		assert.False(t, senderAlwaysFails.Send(taskresult.Message{}))
	})
}
