package taskerror

import (
	"errors"
	"fmt"
	"reflect"

	"github.com/skkuding/codedang/apps/iris/src/service/logger"
)

type ResultCode int8

const DefaultRealTimeLimitMS = 2000

const (
	ACCEPTED ResultCode = iota
	WRONG_ANSWER
	CPU_TIME_LIMIT_EXCEEDED
	REAL_TIME_LIMIT_EXCEEDED
	MEMORY_LIMIT_EXCEEDED
	RUNTIME_ERROR
	COMPILE_ERROR
	TESTCASE_ERROR
	SEGMENTATION_FAULT_ERROR
	SERVER_ERROR
	CANCELED
)

type Error struct {
	Handler string
	Code    ResultCode
	UserMsg string
	Level   logger.Level
	Err     error
}

// Error returns the handler name and the wrapped error.
func (e *Error) Error() string { return fmt.Sprintf("[%s] %s", e.Handler, e.Err) }

// Unwrap returns the wrapped error.
func (e *Error) Unwrap() error { return e.Err }

// New returns a TaskError without a user-facing message.
func New(handler string, code ResultCode, level logger.Level, err error) *Error {
	return &Error{Handler: handler, Code: code, Level: level, Err: err}
}

// ExtractUserMessage returns the user-facing message of the Error in err's
// chain, or "Internal server error" if there is none or its message is empty.
func ExtractUserMessage(err error) string {
	var taskErr *Error
	if errors.As(err, &taskErr) && taskErr.UserMsg != "" {
		return taskErr.UserMsg
	}
	return "Internal server error"
}

// ExtractResultCode returns the result code of the Error in err's chain, or
// SERVER_ERROR if there is none.
func ExtractResultCode(err error) ResultCode {
	var taskErr *Error
	if errors.As(err, &taskErr) {
		return taskErr.Code
	}
	return SERVER_ERROR
}

// Parse returns the error to send with a testcase result of resultCode, or nil
// for ACCEPTED. When res has Signal and RealTime, it refines the code:
// signal 11 becomes SEGMENTATION_FAULT_ERROR unless the code is
// MEMORY_LIMIT_EXCEEDED, and a RUNTIME_ERROR killed by signal 9 after at least
// DefaultRealTimeLimitMS becomes REAL_TIME_LIMIT_EXCEEDED. That threshold is
// fixed and does not use the request's time limit. The level is error for
// SERVER_ERROR and info for other codes.
func Parse(res any, resultCode ResultCode) error {
	if resultCode == ACCEPTED {
		return nil
	}
	level := logger.INFO
	code := resultCode
	signal, realTime, ok := extractSignalAndRealTime(res)
	if ok {
		if signal == 11 && resultCode != MEMORY_LIMIT_EXCEEDED {
			code = SEGMENTATION_FAULT_ERROR
		}
		if realTime >= DefaultRealTimeLimitMS && signal == 9 && resultCode == RUNTIME_ERROR {
			code = REAL_TIME_LIMIT_EXCEEDED
		}
	}
	if code == SERVER_ERROR {
		level = logger.ERROR
	}
	return &Error{Handler: "parse", Code: code, Level: level, Err: fmt.Errorf("result code: %d", code)}
}

// extractSignalAndRealTime reads the int fields Signal and RealTime of a
// struct or struct pointer, or the numbers "signal" and "realTime" of a
// decoded JSON map. ok is false when res has neither.
func extractSignalAndRealTime(res any) (int, int, bool) {
	v := reflect.ValueOf(res)
	if !v.IsValid() {
		return 0, 0, false
	}
	if v.Kind() == reflect.Pointer {
		if v.IsNil() {
			return 0, 0, false
		}
		v = v.Elem()
	}
	if v.Kind() == reflect.Struct {
		signalField := v.FieldByName("Signal")
		realTimeField := v.FieldByName("RealTime")
		if signalField.IsValid() && realTimeField.IsValid() && signalField.Kind() == reflect.Int && realTimeField.Kind() == reflect.Int {
			return int(signalField.Int()), int(realTimeField.Int()), true
		}
	}
	if m, ok := res.(map[string]any); ok {
		signal, hasSignal := m["signal"].(float64)
		realTime, hasRealTime := m["realTime"].(float64)
		if hasSignal && hasRealTime {
			return int(signal), int(realTime), true
		}
	}
	return 0, 0, false
}
