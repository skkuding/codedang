package solution

import (
	"fmt"

	"github.com/skkuding/codedang/apps/iris/src/service/sandbox"
)

const SolutionUnitName = "solution"

type SolutionRequest struct {
	ProblemId        int    `json:"problemId"`
	SolutionLanguage string `json:"solutionLanguage"`
	SolutionCode     string `json:"solutionCode"`
	TestcaseIds      []int  `json:"testcaseIds"`
}

func (r SolutionRequest) Validate() (*SolutionRequest, error) {
	if r.ProblemId <= 0 {
		return nil, fmt.Errorf("problemId must be positive")
	}
	if r.SolutionLanguage == "" {
		return nil, fmt.Errorf("solutionLanguage must not be empty")
	}
	if !sandbox.Language(r.SolutionLanguage).IsValid() {
		return nil, fmt.Errorf("unsupported solutionLanguage: %s", r.SolutionLanguage)
	}
	if r.SolutionCode == "" {
		return nil, fmt.Errorf("solutionCode must not be empty")
	}
	if len(r.TestcaseIds) == 0 {
		return nil, fmt.Errorf("testcaseIds must not be empty")
	}

	seen := make(map[int]struct{}, len(r.TestcaseIds))
	for _, id := range r.TestcaseIds {
		if id <= 0 {
			return nil, fmt.Errorf("testcaseId must be positive: %d", id)
		}
		if _, exists := seen[id]; exists {
			return nil, fmt.Errorf("duplicate testcaseId: %d", id)
		}
		seen[id] = struct{}{}
	}

	return &r, nil
}

type SolutionToolResult struct {
	GeneratedCount int                     `json:"generatedCount"`
	RequestedCount int                     `json:"requestedCount"`
	TestcaseIds    []int                   `json:"testcaseIds"`
	Errors         []SolutionTestcaseError `json:"errors,omitempty"`
}

type SolutionTestcaseError struct {
	TestcaseId int    `json:"testcaseId"`
	Message    string `json:"message"`
	Stderr     string `json:"stderr,omitempty"`
}
