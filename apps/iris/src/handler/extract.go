package handler

import "github.com/skkuding/codedang/apps/iris/src/common/taskerror"

// ExtractUserMessage returns the user-facing message of the TaskError in err's
// chain, or "Internal server error" if there is none or its message is empty.
func ExtractUserMessage(err error) string {
	return taskerror.ExtractUserMessage(err)
}

// ExtractResultCode returns the result code of the TaskError in err's chain,
// or SERVER_ERROR if there is none.
func ExtractResultCode(err error) ResultCode {
	return taskerror.ExtractResultCode(err)
}
