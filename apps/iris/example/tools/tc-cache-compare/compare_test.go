package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fileSource struct{ root *os.Root }

func (s fileSource) OpenObject(_ context.Context, key string) (io.ReadCloser, error) {
	return s.root.Open(filepath.FromSlash(key))
}

type call struct {
	path       string
	cacheID    string
	begin, end time.Time
}

// recorder wraps a worker so tests can see when each side was called.
type recorder struct {
	mu    sync.Mutex
	calls []call
}

func (r *recorder) wrap(next http.Handler, delay time.Duration) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/run" {
			next.ServeHTTP(w, req)
			return
		}
		body, _ := io.ReadAll(req.Body)
		var request runRequest
		json.Unmarshal(body, &request) //nolint:errcheck
		req.Body = io.NopCloser(bytes.NewReader(body))
		c := call{path: req.URL.Path, cacheID: request.CacheID, begin: time.Now()}
		next.ServeHTTP(w, req)
		time.Sleep(delay)
		c.end = time.Now()
		r.mu.Lock()
		r.calls = append(r.calls, c)
		r.mu.Unlock()
	})
}

func setup(t *testing.T) ([]dataset, fileSource) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "fixtures")
	if err := generate(dir, []int64{64 << 10}); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "suite.json"))
	if err != nil {
		t.Fatal(err)
	}
	var suite []dataset
	if err := json.Unmarshal(data, &suite); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(filepath.Join(dir, "objects"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	return suite, fileSource{root}
}

func serve(t *testing.T, handler http.Handler) string {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return server.URL
}

// Two PV workers stand in for both sides: this checks the coordinator.
func TestBothSidesStartTogetherAndHitWaitsForBothMisses(t *testing.T) {
	suite, source := setup(t)
	pv, silo := &recorder{}, &recorder{}
	workers := map[string]string{
		"pv":   serve(t, pv.wrap(newPVWorker(t.TempDir(), source, false), 0)),
		"silo": serve(t, silo.wrap(newPVWorker(t.TempDir(), source, false), 100*time.Millisecond)),
	}
	result, err := compare(context.Background(), suite, workers, 2, 1)
	if err != nil {
		t.Fatal(err)
	}
	modes := map[string]int{}
	for _, r := range result.Rounds {
		modes[r.Mode]++
		for _, side := range []string{"pv", "silo"} {
			if r.Miss[side].BundleGets != 2 || r.Hit[side].BundleGets != 0 {
				t.Fatalf("%s miss/hit downloads: %+v", side, r)
			}
		}
	}
	if modes["together"] != 2 || modes["solo"] != 1 || len(modes) != 2 {
		t.Fatalf("rounds by mode: %v", modes)
	}
	// Warm-up and two together rounds share cache IDs; each has a miss and a hit.
	shared := 0
	for i := 0; i+1 < len(pv.calls); i += 2 {
		miss, hit := pv.calls[i], pv.calls[i+1]
		for j := 0; j+1 < len(silo.calls); j += 2 {
			if silo.calls[j].cacheID != miss.cacheID {
				continue
			}
			shared++
			if gap := miss.begin.Sub(silo.calls[j].begin).Abs(); gap > startDelay {
				t.Fatalf("misses requested %v apart", gap)
			}
			if hit.begin.Before(silo.calls[j].end) {
				t.Fatal("a hit started before the slower miss finished")
			}
		}
	}
	if shared != 3 {
		t.Fatalf("simultaneous rounds: %d", shared)
	}
	var out bytes.Buffer
	if err := printSummary(&out, result); err != nil || !strings.Contains(out.String(), "ascii-64KiB") {
		t.Fatalf("summary: %v\n%s", err, out.String())
	}
}

func TestWorkerWaitsForStartInstant(t *testing.T) {
	suite, source := setup(t)
	workers := map[string]string{"pv": serve(t, newPVWorker(t.TempDir(), source, false))}
	request := runRequest{CacheID: "cmp-1", SetID: suite[0].SetID, ManifestKey: suite[0].ManifestKey}
	before := monotonicMs()
	got, err := together(context.Background(), workers, []string{"pv"}, "/prepare", request)
	if err != nil {
		t.Fatal(err)
	}
	if got["pv"].StartedAtMs < before+float64(startDelay.Milliseconds()) {
		t.Fatal("worker did not wait for the start instant")
	}
	// Reusing a cache ID would silently turn a miss into a hit.
	if _, err := together(context.Background(), workers, []string{"pv"}, "/prepare", request); err == nil {
		t.Fatal("existing cache accepted as empty")
	}
}

func TestCompareRejectsUnequalResults(t *testing.T) {
	suite, source := setup(t)
	tamper := func(change func(*runResult)) http.Handler {
		worker := newPVWorker(t.TempDir(), source, false)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/run" {
				worker.ServeHTTP(w, r)
				return
			}
			recorded := httptest.NewRecorder()
			worker.ServeHTTP(recorded, r)
			var result runResult
			json.Unmarshal(recorded.Body.Bytes(), &result) //nolint:errcheck
			change(&result)
			json.NewEncoder(w).Encode(result) //nolint:errcheck
		})
	}
	for want, change := range map[string]func(*runResult){
		"different content": func(r *runResult) { r.ContentSHA256 = "other" },
		"unexpected work":   func(r *runResult) { r.BundleGets++ },
	} {
		workers := map[string]string{
			"pv":   serve(t, newPVWorker(t.TempDir(), source, false)),
			"silo": serve(t, tamper(change)),
		}
		if _, err := compare(context.Background(), suite, workers, 1, 0); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("%s: got %v", want, err)
		}
	}
}

func TestGenerateIsDeterministicASCII(t *testing.T) {
	first, _ := setup(t)
	second, _ := setup(t)
	if fmt.Sprint(first) != fmt.Sprint(second) {
		t.Fatal("fixtures differ between runs")
	}
	for _, c := range alphabet {
		if c > 127 {
			t.Fatal("alphabet must be ASCII")
		}
	}
}
