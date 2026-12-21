package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/skkuding/codedang/apps/iris/src/loader"
	"github.com/skkuding/codedang/apps/iris/src/service/testcase"
	"golang.org/x/sys/unix"
)

var validCacheID = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,60}$`)

// newPVWorker serves the PV PoC loader. Each cacheId is a separate directory,
// so a new ID always starts with an empty cache and nothing has to be deleted.
// With cachedManifest, a hit that makes any origin request is an error.
func newPVWorker(cacheRoot string, source loader.BundleSource, cachedManifest bool) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(http.ResponseWriter, *http.Request) {})
	handle := func(route string, action func(context.Context, string, runRequest) (any, error)) {
		mux.HandleFunc("POST "+route, func(w http.ResponseWriter, r *http.Request) {
			var request runRequest
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil || !validCacheID.MatchString(request.CacheID) {
				http.Error(w, "invalid request", http.StatusBadRequest)
				return
			}
			result, err := action(r.Context(), filepath.Join(cacheRoot, request.CacheID), request)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			json.NewEncoder(w).Encode(result) //nolint:errcheck
		})
	}
	// An untimed manifest read leaves an open S3 connection for the timed phase.
	warm := func(ctx context.Context, _ string, request runRequest) (any, error) {
		_, err := loader.LoadManifest(ctx, source, request.ManifestKey, request.SetID)
		return struct{}{}, err
	}
	handle("/warm", warm)
	handle("/prepare", func(ctx context.Context, dir string, request runRequest) (any, error) {
		if err := os.Mkdir(dir, 0o750); err != nil {
			return nil, err
		}
		return warm(ctx, dir, request)
	})
	handle("/run", func(ctx context.Context, dir string, request runRequest) (any, error) {
		counted := &countingSource{source: source}
		time.Sleep(time.Duration((request.StartAtMs - monotonicMs()) * float64(time.Millisecond)))
		startedAt := monotonicMs()
		start := time.Now()
		loaded, err := testcase.GetVersionedTestcase(ctx, dir, counted, request.SetID, request.ManifestKey, testcase.ALL)
		elapsed := time.Since(start)
		if err != nil {
			return nil, err
		}
		if cachedManifest && counted.gets == 0 && counted.opens != 0 {
			return nil, fmt.Errorf("hit made %d origin requests", counted.opens)
		}
		result := runResult{
			StartedAtMs:  startedAt,
			Milliseconds: float64(elapsed) / float64(time.Millisecond),
			BundleGets:   counted.gets,
			BundleBytes:  counted.bytes,
		}
		hash := sha256.New()
		for _, tc := range loaded.Elements {
			result.RawBytes += int64(len(tc.In) + len(tc.Out))
			fmt.Fprintf(hash, "%d:%d:%d:", tc.Id, len(tc.In), len(tc.Out))
			io.WriteString(hash, tc.In)  //nolint:errcheck
			io.WriteString(hash, tc.Out) //nolint:errcheck
		}
		result.ContentSHA256 = fmt.Sprintf("%x", hash.Sum(nil))
		return result, nil
	})
	return mux
}

// monotonicMs reads the same clock as process.hrtime in silo-worker.mjs.
func monotonicMs() float64 {
	var now unix.Timespec
	if err := unix.ClockGettime(unix.CLOCK_MONOTONIC, &now); err != nil {
		panic(err)
	}
	return float64(now.Nano()) / 1e6
}

// countingSource counts bundle downloads, which must be zero on a hit.
type countingSource struct {
	source loader.BundleSource
	opens  int
	gets   int
	bytes  int64
}

func (s *countingSource) OpenObject(ctx context.Context, key string) (io.ReadCloser, error) {
	s.opens++
	body, err := s.source.OpenObject(ctx, key)
	if err != nil || !strings.HasSuffix(key, ".tar.zst") {
		return body, err
	}
	s.gets++
	return &countingBody{ReadCloser: body, total: &s.bytes}, nil
}

type countingBody struct {
	io.ReadCloser
	total *int64
}

func (b *countingBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	*b.total += int64(n)
	return n, err
}
