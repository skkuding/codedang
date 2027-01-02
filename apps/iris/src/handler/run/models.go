package run

import (
	"fmt"

	"github.com/skkuding/codedang/apps/iris/src/loader"
	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
)

type RunRequest struct {
	Code                     string               `json:"code"`
	Language                 string               `json:"language"`
	ProblemId                int                  `json:"problemId"`
	TimeLimit                int                  `json:"timeLimit"`
	MemoryLimit              int                  `json:"memoryLimit"`
	UserTestcases            *[]loader.ElementOut `json:"userTestcases,omitempty"`
	StopOnNotAccepted        bool                 `json:"stopOnNotAccepted,omitempty"`
	JudgeOnlyHiddenTestcases bool                 `json:"judgeOnlyHiddenTestcases,omitempty"`
	ContainHiddenTestcases   bool                 `json:"containHiddenTestcases,omitempty"`
	IsInteractive            bool                 `json:"isInteractive,omitempty"`
}

// Validate checks that code and language are set, the language is supported,
// problemId is not zero, and timeLimit and memoryLimit are positive. Unlike the
// judge request, a negative problemId passes. It returns a copy of the
// request.
func (r RunRequest) Validate() (*RunRequest, error) {
	if r.Code == "" {
		return nil, fmt.Errorf("code must not be empty")
	}
	if r.Language == "" {
		return nil, fmt.Errorf("language must not be empty")
	}
	if !sandbox.Language(r.Language).IsValid() {
		return nil, fmt.Errorf("unsupported language: %s", r.Language)
	}
	if r.ProblemId == 0 {
		return nil, fmt.Errorf("problemId must not be empty or zero")
	}
	if r.TimeLimit <= 0 {
		return nil, fmt.Errorf("timeLimit must not be empty or less than 0")
	}
	if r.MemoryLimit <= 0 {
		return nil, fmt.Errorf("memoryLimit must not be empty or less than 0")
	}
	return &r, nil
}

type RunResult struct {
	TestcaseId int    `json:"testcaseId"`
	Output     string `json:"output"`
	CpuTime    int    `json:"cpuTime"`
	RealTime   int    `json:"realTime"`
	Memory     int    `json:"memory"`
	Signal     int    `json:"signal"`
	ExitCode   int    `json:"exitCode"`
	ErrorCode  int    `json:"errorCode"`
	Error      string `json:"error"`
}

// SetRunExecResult copies the resource usage and exit information of
// execResult into r.
func (r *RunResult) SetRunExecResult(execResult sandbox.ExecResult) {
	r.CpuTime = execResult.CpuTime
	r.RealTime = execResult.RealTime
	r.Memory = execResult.Memory
	r.Signal = execResult.Signal
	r.ExitCode = execResult.ExitCode
	r.ErrorCode = execResult.ErrorCode
}
