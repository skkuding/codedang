package handler

import "github.com/skkuding/codedang/apps/iris/src/common/taskerror"

// ParseError returns the error to send with a testcase result of resultCode,
// or nil for ACCEPTED. It may refine the code from res; see taskerror.Parse.
func ParseError(res any, resultCode ResultCode) error {
	return taskerror.Parse(res, resultCode)
}
