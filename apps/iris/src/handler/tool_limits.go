package handler

import (
	"fmt"
	"os"
	"strconv"
)

const (
	ToolTimeLimitEnv       = "POLYGON_TOOL_TIME_LIMIT_MS"
	ToolMemoryLimitEnv     = "POLYGON_TOOL_MEMORY_LIMIT_BYTES"
	ToolMaxWorkersEnv      = "POLYGON_TOOL_MAX_WORKERS"
	GenerateRetryCountEnv  = "GENERATE_RETRY_COUNT"
	DefaultToolTimeLimit   = 2000
	DefaultToolMemoryLimit = 512 * 1024 * 1024
	DefaultGenerateRetries = 1
	DefaultToolMaxWorkers  = 4
)

type ToolExecutionLimits struct {
	TimeLimit   int
	MemoryLimit int
}

// ToolLimitsFromEnv reads the limits for problem tools from
// POLYGON_TOOL_TIME_LIMIT_MS (default 2000) and
// POLYGON_TOOL_MEMORY_LIMIT_BYTES (default 512 MiB).
// It returns an error if either is set but is not a positive integer.
func ToolLimitsFromEnv() (ToolExecutionLimits, error) {
	timeLimit, err := positiveIntFromEnv(ToolTimeLimitEnv, DefaultToolTimeLimit)
	if err != nil {
		return ToolExecutionLimits{}, err
	}
	memoryLimit, err := positiveIntFromEnv(ToolMemoryLimitEnv, DefaultToolMemoryLimit)
	if err != nil {
		return ToolExecutionLimits{}, err
	}
	return ToolExecutionLimits{TimeLimit: timeLimit, MemoryLimit: memoryLimit}, nil
}

// WorkerCountFromEnv returns how many workers to use for total jobs: the value
// of env name, or fallback when it is unset, capped at total and at
// POLYGON_TOOL_MAX_WORKERS (default 4). It returns 0 when total is not positive.
// It returns an error if either variable is set but is not a positive integer.
func WorkerCountFromEnv(name string, total, fallback int) (int, error) {
	if total <= 0 {
		return 0, nil
	}
	workers, err := positiveIntFromEnv(name, fallback)
	if err != nil {
		return 0, err
	}
	if workers > total {
		workers = total
	}
	maxWorkers, err := positiveIntFromEnv(ToolMaxWorkersEnv, DefaultToolMaxWorkers)
	if err != nil {
		return 0, err
	}
	if workers > maxWorkers {
		workers = maxWorkers
	}
	return workers, nil
}

// RetryCountFromEnv returns the retry count in env name, or fallback when it is
// unset. Zero is allowed.
// It returns an error if the value is negative or is not an integer.
func RetryCountFromEnv(name string, fallback int) (int, error) {
	raw := os.Getenv(name)
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < 0 {
		return 0, fmt.Errorf("%s must be a non-negative integer", name)
	}
	return value, nil
}

// positiveIntFromEnv returns the integer in env name, or fallback when it is
// unset. It returns an error if the value is not a positive integer.
func positiveIntFromEnv(name string, fallback int) (int, error) {
	raw := os.Getenv(name)
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value <= 0 {
		return 0, fmt.Errorf("%s must be a positive integer", name)
	}
	return value, nil
}
