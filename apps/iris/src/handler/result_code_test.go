package handler

import (
	"errors"
	"testing"

	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestSandboxStatusCodeToJudgeResultCode(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name     string
		status   sandbox.StatusCode
		expected ResultCode
	}{
		{"run success", sandbox.RUN_SUCCESS, ACCEPTED},
		{"cpu time limit exceeded", sandbox.CPU_TIME_LIMIT_EXCEEDED, CPU_TIME_LIMIT_EXCEEDED},
		{"real time limit exceeded", sandbox.REAL_TIME_LIMIT_EXCEEDED, REAL_TIME_LIMIT_EXCEEDED},
		{"memory limit exceeded", sandbox.MEMORY_LIMIT_EXCEEDED, MEMORY_LIMIT_EXCEEDED},
		{"runtime error", sandbox.RUNTIME_ERROR, RUNTIME_ERROR},
		{"compile error", sandbox.COMPILE_ERROR, COMPILE_ERROR},
		{"segmentation fault", sandbox.SEGMENTATION_FAULT_ERROR, SEGMENTATION_FAULT_ERROR},
		{"server error", sandbox.SERVER_ERROR, SERVER_ERROR},
		{"unknown status", sandbox.StatusCode(127), SERVER_ERROR},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			assert.Equal(t, tt.expected, SandboxStatusCodeToJudgeResultCode(tt.status))
		})
	}
}

func TestExtractAndParseErrorHelpers(t *testing.T) {
	t.Parallel()

	taskErr := &TaskError{
		Handler: "judge",
		Code:    WRONG_ANSWER,
		UserMsg: "output mismatch",
		Level:   logger.INFO,
		Err:     errors.New("output mismatch"),
	}
	assert.Equal(t, "output mismatch", ExtractUserMessage(taskErr))
	assert.Equal(t, WRONG_ANSWER, ExtractResultCode(taskErr))

	assert.Nil(t, ParseError(map[string]any{"ok": true}, ACCEPTED))
	parsed := ParseError(map[string]any{"testcaseId": 1}, WRONG_ANSWER)
	require.Error(t, parsed)
	assert.Equal(t, WRONG_ANSWER, ExtractResultCode(parsed))
}
