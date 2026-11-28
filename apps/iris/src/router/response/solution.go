package response

import (
	"encoding/json"

	"github.com/skkuding/codedang/apps/iris/src/common/taskerror"
)

type SolutionResponse struct {
	MessageId  string               `json:"messageId"`
	ProblemId  int                  `json:"problemId"`
	ToolType   string               `json:"toolType"`
	ResultCode taskerror.ResultCode `json:"resultCode"`
	ToolResult json.RawMessage      `json:"toolResult"`
	Error      string               `json:"error"`
}

func NewSolutionResponse(
	messageID string,
	problemID int,
	data json.RawMessage,
	err error,
) *SolutionResponse {
	resultCode, message := toolResult(err)

	return &SolutionResponse{
		MessageId:  messageID,
		ProblemId:  problemID,
		ToolType:   "solution",
		ResultCode: resultCode,
		ToolResult: data,
		Error:      message,
	}
}

func (r *SolutionResponse) Marshal() ([]byte, error) {
	return JSONMarshal(r)
}
