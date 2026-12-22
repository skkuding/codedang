package loader

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"time"

	"github.com/lib/pq"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
)

type Postgres struct {
	client *sql.DB
	logger logger.Logger
}

// NewPostgresDataSource returns a Postgres source for DATABASE_URL. It does
// not connect until the first query. DATABASE_CONNECTION_LIMIT, if set, caps
// the open connections.
// It returns an error if the URL is invalid or the limit is not a positive
// integer.
func NewPostgresDataSource(logProvider logger.Logger) (*Postgres, error) {
	connStr := os.Getenv("DATABASE_URL")
	data, err := parseDatabaseURL(connStr)
	if err != nil {
		return nil, fmt.Errorf("failed to access database: %w", err)
	}
	db, err := sql.Open("postgres", data)

	if err != nil {
		return nil, fmt.Errorf("failed to access database: %w", err)
	}
	if connectionLimit := os.Getenv("DATABASE_CONNECTION_LIMIT"); connectionLimit != "" {
		maxOpenConnections, err := strconv.Atoi(connectionLimit)
		if err != nil || maxOpenConnections <= 0 {
			return nil, fmt.Errorf("invalid database connection limit %q", connectionLimit)
		}
		db.SetMaxOpenConns(maxOpenConnections)
	}

	return &Postgres{client: db, logger: logProvider}, nil
}

// parseDatabaseURL converts a Prisma DATABASE_URL into a lib/pq connection
// string. It drops the Prisma-only schema parameter and defaults sslmode to
// disable.
// It returns an error if the scheme is not postgres or postgresql, or if
// sslmode is not disable, require, verify-ca, or verify-full.
func parseDatabaseURL(databaseURL string) (string, error) {
	parsed, err := url.Parse(databaseURL)
	if err != nil {
		return "", fmt.Errorf("invalid database URL: %w", err)
	}
	if parsed.Scheme != "postgres" && parsed.Scheme != "postgresql" {
		return "", fmt.Errorf("invalid database URL scheme %q", parsed.Scheme)
	}

	query, err := url.ParseQuery(parsed.RawQuery)
	if err != nil {
		return "", fmt.Errorf("invalid database URL query: %w", err)
	}
	query.Del("schema")
	switch sslMode := query.Get("sslmode"); sslMode {
	case "":
		query.Set("sslmode", "disable")
	case "disable", "require", "verify-ca", "verify-full":
	default:
		return "", fmt.Errorf("unsupported sslmode %q", sslMode)
	}

	parsed.RawQuery = query.Encode()
	return parsed.String(), nil
}

// todo: need to introduce prisma like ORM

// Save replaces the current testcases of one problem with elements in a
// single transaction. Existing testcases are marked outdated, not deleted.
// Element IDs are ignored; Postgres assigns new ones. Empty elements is a
// no-op.
//
// It returns an error in the following cases:
//   - elements belong to more than one problem
//   - A database step before the commit fails; the transaction is rolled back
//   - The commit fails; the replacement may or may not have been saved, so a
//     retry is not known to be safe
func (p *Postgres) Save(ctx context.Context, elements []ElementIn) error {
	start := time.Now()
	p.logger.Log(logger.INFO, fmt.Sprintf("sql.save.start items=%d", len(elements)))
	if len(elements) == 0 {
		p.logger.Log(logger.WARN, "sql.save.skip reason=empty_elements")
		return nil
	}

	problemID := elements[0].ProblemId
	for _, element := range elements[1:] {
		if element.ProblemId != problemID {
			return fmt.Errorf("all testcases must have the same problemId")
		}
	}

	tx, err := p.client.BeginTx(ctx, nil)
	if err != nil {
		p.logger.Log(logger.ERROR, fmt.Sprintf("sql.save.failed stage=begin_tx err=%v", err))
		return fmt.Errorf("failed to begin transaction: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck

	if _, err := tx.ExecContext(
		ctx,
		`UPDATE public.problem_testcase
		 SET is_outdated = true, outdate_time = NOW()
		 WHERE problem_id = $1 AND is_outdated = false`,
		problemID,
	); err != nil {
		p.logger.Log(logger.ERROR, fmt.Sprintf("sql.save.failed stage=retire problem_id=%d err=%v", problemID, err))
		return fmt.Errorf("failed to retire existing testcases: %w", err)
	}

	stmt, err := tx.PrepareContext(ctx, pq.CopyInSchema(
		"public",
		"problem_testcase",
		"problem_id",
		"input",
		"output",
		"is_hidden_testcase",
		"update_time",
	))
	if err != nil {
		p.logger.Log(logger.ERROR, fmt.Sprintf("sql.save.failed stage=prepare err=%v", err))
		return fmt.Errorf("failed to prepare statement: %w", err)
	}
	defer stmt.Close() //nolint:errcheck

	for idx, element := range elements {
		if _, err := stmt.ExecContext(ctx, element.ProblemId, element.In, element.Out, element.Hidden, start); err != nil {
			p.logger.Log(logger.ERROR, fmt.Sprintf("sql.save.failed stage=exec index=%d err=%v", idx, err))
			return fmt.Errorf("failed to save testcase: %w", err)
		}
	}
	if _, err := stmt.ExecContext(ctx); err != nil {
		p.logger.Log(logger.ERROR, fmt.Sprintf("sql.save.failed stage=flush err=%v", err))
		return fmt.Errorf("failed to flush testcase batch: %w", err)
	}

	if err := tx.Commit(); err != nil {
		p.logger.Log(logger.ERROR, fmt.Sprintf("sql.save.failed stage=commit err=%v", err))
		return fmt.Errorf("failed to commit transaction: %w", err)
	}
	p.logger.Log(
		logger.INFO,
		fmt.Sprintf("sql.save.done inserted=%d duration=%s", len(elements), time.Since(start)),
	)
	return nil
}

// Get returns the current testcases of problem key, filtered by eType and
// ordered public first, then by ID.
// It returns an error if eType is invalid, the query fails, or no testcase is
// found.
func (p *Postgres) Get(ctx context.Context, key string, eType ElementType) ([]ElementOut, error) {
	const base = `SELECT id, input, output, is_hidden_testcase
FROM public.problem_testcase
WHERE problem_id = $1 AND is_outdated = false`

	var (
		query string
		args  = []any{key}
	)
	switch eType {
	case ALL:
		query = base
	case HIDDEN_ONLY:
		query = base + " AND is_hidden_testcase = true"
	case PUBLIC_ONLY:
		query = base + " AND is_hidden_testcase = false"
	default:
		return nil, fmt.Errorf("invalid element type: %d", eType)
	}
	query = query + " ORDER BY is_hidden_testcase, id"

	start := time.Now()
	p.logger.Log(logger.INFO, fmt.Sprintf("sql.get.start problem_id=%s element_type=%d", key, eType))

	rows, err := p.client.QueryContext(ctx, query, args...)
	if err != nil {
		p.logger.Log(
			logger.ERROR,
			fmt.Sprintf("sql.get.failed stage=query problem_id=%s element_type=%d err=%v", key, eType, err),
		)
		return nil, fmt.Errorf("failed to get key: %w", err)
	}

	defer rows.Close() //nolint:errcheck

	var result []ElementOut

	for rows.Next() {
		var id int
		var input string
		var output string
		var hidden bool

		if err := rows.Scan(&id, &input, &output, &hidden); err != nil {
			p.logger.Log(
				logger.ERROR,
				fmt.Sprintf("sql.get.failed stage=scan problem_id=%s err=%v", key, err),
			)
			return nil, fmt.Errorf("database fetch error: %w", err)
		}

		result = append(result, ElementOut{
			Id:     id,
			In:     input,
			Out:    output,
			Hidden: hidden,
		})
	}
	if err := rows.Err(); err != nil {
		p.logger.Log(logger.ERROR, fmt.Sprintf("sql.get.failed stage=iterate problem_id=%s err=%v", key, err))
		return nil, fmt.Errorf("database fetch error: %w", err)
	}

	if len(result) == 0 {
		p.logger.Log(
			logger.WARN,
			fmt.Sprintf("sql.get.done problem_id=%s rows=0 duration=%s", key, time.Since(start)),
		)
		return nil, fmt.Errorf("no testcase found for problemId: %s", key)
	}

	p.logger.Log(
		logger.INFO,
		fmt.Sprintf("sql.get.done problem_id=%s rows=%d duration=%s", key, len(result), time.Since(start)),
	)

	return result, nil
}
