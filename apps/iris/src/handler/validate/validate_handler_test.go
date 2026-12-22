package validate

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestValidateValidate(t *testing.T) {
	t.Run("invalid problemId", func(t *testing.T) {
		t.Parallel()
		req := ValidateRequest{
			TestcaseIds:   []int{1, 2},
			Language:      "C",
			ValidatorCode: "print('')",
		}
		result, err := req.Validate()

		assert.Nil(t, result)
		assert.EqualError(t, err, "problemId must not be empty or zero")
	})

	t.Run("invalid language", func(t *testing.T) {
		t.Parallel()
		req := ValidateRequest{
			TestcaseIds:   []int{1, 2},
			ProblemId:     1,
			ValidatorCode: "print('')",
		}
		result, err := req.Validate()

		assert.Nil(t, result)
		assert.EqualError(t, err, "language must not be empty")
	})

	t.Run("invalid validatorCode", func(t *testing.T) {
		t.Parallel()
		req := ValidateRequest{
			TestcaseIds: []int{1, 2},
			ProblemId:   1,
			Language:    "C",
		}
		result, err := req.Validate()

		assert.Nil(t, result)
		assert.EqualError(t, err, "validatorCode must not be empty")
	})

	t.Run("unsupported language", func(t *testing.T) {
		t.Parallel()
		req := ValidateRequest{
			TestcaseIds:   []int{1, 2},
			ProblemId:     1,
			Language:      "COBOL",
			ValidatorCode: "print('')",
		}
		result, err := req.Validate()

		assert.Nil(t, result)
		assert.EqualError(t, err, "unsupported language: COBOL")
	})

	t.Run("missing testcaseIds", func(t *testing.T) {
		t.Parallel()
		req := ValidateRequest{
			ProblemId:     1,
			Language:      "C",
			ValidatorCode: "int main(){}",
			TestcaseIds:   nil,
		}
		result, err := req.Validate()
		assert.Nil(t, result)
		assert.EqualError(t, err, "testcaseIds must not be empty")
	})

	t.Run("zero testcaseId", func(t *testing.T) {
		t.Parallel()
		req := ValidateRequest{
			ProblemId:     1,
			Language:      "C",
			ValidatorCode: "int main(){}",
			TestcaseIds:   []int{1, 0},
		}
		result, err := req.Validate()
		assert.Nil(t, result)
		assert.EqualError(t, err, "testcaseId must be positive: 0")
	})

	t.Run("negative testcaseId", func(t *testing.T) {
		t.Parallel()
		req := ValidateRequest{
			ProblemId:     1,
			Language:      "C",
			ValidatorCode: "int main(){}",
			TestcaseIds:   []int{-1},
		}
		result, err := req.Validate()
		assert.Nil(t, result)
		assert.EqualError(t, err, "testcaseId must be positive: -1")
	})

	t.Run("duplicate testcaseId", func(t *testing.T) {
		t.Parallel()
		req := ValidateRequest{
			ProblemId:     1,
			Language:      "C",
			ValidatorCode: "int main(){}",
			TestcaseIds:   []int{1, 1},
		}
		result, err := req.Validate()
		assert.Nil(t, result)
		assert.EqualError(t, err, "duplicate testcaseId: 1")
	})

	t.Run("valid request", func(t *testing.T) {
		t.Parallel()
		req := ValidateRequest{
			TestcaseIds:   []int{1, 2},
			ProblemId:     1,
			Language:      "C",
			ValidatorCode: "print('')",
		}
		result, err := req.Validate()

		assert.NotNil(t, result)
		assert.Nil(t, err)
	})
}
