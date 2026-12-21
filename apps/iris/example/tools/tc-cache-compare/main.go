// Command tc-cache-compare runs the local PV PoC and the Silo PoC against the
// same S3 objects at the same moment. See run.sh for the full procedure.
//
//	generate   write fixtures (never uploads)
//	pv-worker  serve the PV PoC loader
//	compare    start both workers together and write a JSON report to stdout
package main

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"math/rand"
	"net/http"
	"os"
	"os/signal"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"text/tabwriter"
	"time"

	"github.com/klauspost/compress/zstd"
	"github.com/skkuding/codedang/apps/iris/src/loader"
)

const (
	startDelay = 200 * time.Millisecond
	// A together round is only comparable if both sides really began together.
	maxStartSkewMs = 50
	alphabet       = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+\n"
)

type dataset struct {
	Name        string `json:"name"`
	SetID       string `json:"testcaseSetId"`
	ManifestKey string `json:"manifestKey"`
	RawBytes    int64  `json:"rawBytes"`
	BundleBytes int64  `json:"bundleBytes"`
}

// runRequest and runResult are the protocol shared with silo-worker.mjs.
// Start times are CLOCK_MONOTONIC milliseconds, which all containers on a host
// share. The wall clock is unusable here: WSL2 steps it by seconds at a time.
type runRequest struct {
	CacheID     string  `json:"cacheId"`
	SetID       string  `json:"testcaseSetId"`
	ManifestKey string  `json:"manifestKey"`
	StartAtMs   float64 `json:"startAtMs,omitempty"`
}

type runResult struct {
	StartedAtMs   float64 `json:"startedAtMs"`
	Milliseconds  float64 `json:"milliseconds"`
	RawBytes      int64   `json:"rawBytes"`
	ContentSHA256 string  `json:"contentSha256"`
	BundleGets    int     `json:"bundleGets"`
	BundleBytes   int64   `json:"bundleBytes"`
}

type round struct {
	Dataset string `json:"dataset"`
	Round   int    `json:"round"`
	// Mode is "together" or "solo". Solo rounds only show interference.
	Mode        string               `json:"mode"`
	Miss        map[string]runResult `json:"miss"`
	Hit         map[string]runResult `json:"hit"`
	StartSkewMs float64              `json:"maxStartSkewMs"`
}

type report struct {
	StartedAt string    `json:"startedAt"`
	Notes     []string  `json:"notes"`
	Suite     []dataset `json:"suite"`
	Rounds    []round   `json:"rounds"`
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: tc-cache-compare generate|pv-worker|compare [flags]")
	}
	flags := flag.NewFlagSet(args[0], flag.ContinueOnError)
	switch args[0] {
	case "generate":
		out := flags.String("out", "", "new fixture directory")
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		if *out == "" {
			return errors.New("-out is required")
		}
		return generate(*out, []int64{1 << 20, 10 << 20, 50 << 20})
	case "pv-worker":
		addr := flags.String("addr", ":8080", "listen address")
		cache := flags.String("cache-root", "/cache", "directory on the PV filesystem")
		bucket := flags.String("bucket", os.Getenv("ORIGIN_S3_BUCKET"), "origin bucket")
		cachedManifest := flags.Bool("cached-manifest", false, "fail if a hit makes any origin request (v2)")
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		source, err := loader.NewS3DataSource(*bucket)
		if err != nil {
			return err
		}
		server := &http.Server{Addr: *addr, Handler: newPVWorker(*cache, source, *cachedManifest)}
		context.AfterFunc(ctx, func() { server.Close() })
		if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	case "compare":
		suitePath := flags.String("suite", "", "suite.json written by generate")
		pvURL := flags.String("pv", "http://pv-worker:8080", "PV worker URL")
		siloURL := flags.String("silo", "http://silo-worker:8080", "Silo worker URL")
		repeats := flags.Int("repeats", 5, "together rounds per dataset")
		solo := flags.Int("solo", 2, "solo rounds per dataset, for the interference check")
		cachedManifest := flags.Bool("cached-manifest", false, "describe the v2 setup in the report notes")
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		data, err := os.ReadFile(*suitePath)
		if err != nil {
			return err
		}
		var suite []dataset
		if err := json.Unmarshal(data, &suite); err != nil {
			return err
		}
		result, err := compare(ctx, suite, map[string]string{"pv": *pvURL, "silo": *siloURL}, *repeats, *solo)
		if err != nil {
			return err
		}
		if *cachedManifest {
			result.Notes = slices.Concat(result.Notes[:2], v2Notes, result.Notes[4:])
		}
		encoder := json.NewEncoder(os.Stdout)
		encoder.SetIndent("", "  ")
		if err := encoder.Encode(result); err != nil {
			return err
		}
		return printSummary(os.Stderr, result)
	default:
		return fmt.Errorf("unknown command %q", args[0])
	}
}

// v2Notes replace the manifest and runtime notes of the first comparison.
var v2Notes = []string{
	"Both sides cache the manifest: a hit makes no request to the origin S3.",
	"The timer covers each loader function. Both are Go; the Silo loader is a Go reimplementation of the Node.js PoC loader.",
}

func compare(ctx context.Context, suite []dataset, workers map[string]string, repeats, solo int) (*report, error) {
	if len(suite) == 0 || repeats < 1 || solo < 0 {
		return nil, errors.New("a suite, positive -repeats and non-negative -solo are required")
	}
	for name, url := range workers {
		if err := waitHealthy(ctx, url); err != nil {
			return nil, fmt.Errorf("%s worker: %w", name, err)
		}
	}
	started := time.Now().UTC()
	result := &report{StartedAt: started.Format(time.RFC3339), Suite: suite, Notes: []string{
		"Together: both PoCs start the same phase at one instant and share bandwidth, CPU and disk. A hit starts after both misses finish.",
		"Solo: one PoC at a time, only to check whether sharing changes the ranking.",
		"Every request, hit or miss, fetches the manifest from S3 on both sides.",
		"The timer covers each PoC's loader function. PV is Go and Silo is Node.js, so results include runtime differences.",
		"One warm-up round per dataset is discarded. OS page cache and Silo's own cache are not cleared.",
	}}
	sequence := 0
	oneRound := func(d dataset, number int, groups [][]string, mode string) (round, error) {
		r := round{Dataset: d.Name, Round: number, Mode: mode, Miss: map[string]runResult{}, Hit: map[string]runResult{}}
		for _, group := range groups {
			sequence++
			request := runRequest{CacheID: fmt.Sprintf("cmp-%d-%d", started.UnixMilli(), sequence), SetID: d.SetID, ManifestKey: d.ManifestKey}
			for _, phase := range []struct {
				path    string
				bundles int
				bytes   int64
				into    map[string]runResult
			}{{"/prepare", 2, d.BundleBytes, r.Miss}, {"/warm", 0, 0, r.Hit}} {
				results, err := together(ctx, workers, group, phase.path, request)
				if err != nil {
					return r, fmt.Errorf("%s %s round %d: %w", d.Name, mode, number, err)
				}
				first, last := math.Inf(1), math.Inf(-1)
				for name, got := range results {
					if got.RawBytes != d.RawBytes || got.BundleGets != phase.bundles || got.BundleBytes != phase.bytes {
						return r, fmt.Errorf("%s round %d: %s did unexpected work: %+v", d.Name, number, name, got)
					}
					if got.ContentSHA256 != results[group[0]].ContentSHA256 {
						return r, fmt.Errorf("%s round %d: PV and Silo returned different content", d.Name, number)
					}
					first, last = min(first, got.StartedAtMs), max(last, got.StartedAtMs)
					phase.into[name] = got
				}
				r.StartSkewMs = max(r.StartSkewMs, last-first)
			}
		}
		return r, nil
	}
	both := [][]string{{"pv", "silo"}}
	for _, d := range suite {
		if _, err := oneRound(d, 0, both, "warm-up"); err != nil {
			return nil, err
		}
		for i := 1; i <= max(repeats, solo); i++ {
			if i <= repeats {
				r, err := oneRound(d, i, both, "together")
				if err != nil {
					return nil, err
				}
				if r.StartSkewMs > maxStartSkewMs {
					return nil, fmt.Errorf("%s round %d: workers started %.0f ms apart", d.Name, i, r.StartSkewMs)
				}
				result.Rounds = append(result.Rounds, r)
				fmt.Fprintf(os.Stderr, "%s %d/%d  miss pv %.0f silo %.0f ms | hit pv %.0f silo %.0f ms\n", d.Name, i, repeats,
					r.Miss["pv"].Milliseconds, r.Miss["silo"].Milliseconds, r.Hit["pv"].Milliseconds, r.Hit["silo"].Milliseconds)
			}
			if i <= solo {
				groups := [][]string{{"pv"}, {"silo"}}
				if i%2 == 0 {
					slices.Reverse(groups)
				}
				r, err := oneRound(d, i, groups, "solo")
				if err != nil {
					return nil, err
				}
				result.Rounds = append(result.Rounds, r)
			}
		}
	}
	return result, nil
}

// together prepares every worker in the group, then gives all of them the same
// start instant and waits for all to finish.
func together(ctx context.Context, workers map[string]string, group []string, preparePath string, request runRequest) (map[string]runResult, error) {
	fanOut := func(path string, body runRequest) (map[string]runResult, error) {
		type answer struct {
			name   string
			result runResult
			err    error
		}
		answers := make(chan answer, len(group))
		for _, name := range group {
			go func() {
				a := answer{name: name}
				a.err = post(ctx, workers[name]+path, body, &a.result)
				answers <- a
			}()
		}
		results := map[string]runResult{}
		var failed error
		for range group {
			a := <-answers
			if a.err != nil {
				failed = errors.Join(failed, fmt.Errorf("%s: %w", a.name, a.err))
			}
			results[a.name] = a.result
		}
		return results, failed
	}
	if _, err := fanOut(preparePath, request); err != nil {
		return nil, err
	}
	request.StartAtMs = monotonicMs() + float64(startDelay.Milliseconds())
	return fanOut("/run", request)
}

func post(ctx context.Context, url string, body, into any) error {
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(data))
	if err != nil {
		return err
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	answer, err := io.ReadAll(response.Body)
	if err != nil {
		return err
	}
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: %s", response.Status, strings.TrimSpace(string(answer)))
	}
	return json.Unmarshal(answer, into)
}

func waitHealthy(ctx context.Context, url string) error {
	var last error
	for range 60 {
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, url+"/healthz", nil)
		if err != nil {
			return err
		}
		response, err := http.DefaultClient.Do(request)
		if err == nil {
			response.Body.Close()
			if response.StatusCode == http.StatusOK {
				return nil
			}
			err = errors.New(response.Status)
		}
		last = err
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
	}
	return fmt.Errorf("not ready after 30s: %w", last)
}

func printSummary(w io.Writer, r *report) error {
	table := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	fmt.Fprintln(table, "\ndataset\tphase\tmode\tn\tPV median (min-max) ms\tSilo median (min-max) ms\tSilo/PV\tPV faster")
	skew := 0.0
	for _, d := range r.Suite {
		for _, phase := range []string{"miss", "hit"} {
			for _, mode := range []string{"together", "solo"} {
				var pv, silo, ratios []float64
				wins := 0
				for _, item := range r.Rounds {
					if item.Dataset != d.Name || item.Mode != mode {
						continue
					}
					skew = max(skew, item.StartSkewMs)
					results := item.Miss
					if phase == "hit" {
						results = item.Hit
					}
					p, s := results["pv"].Milliseconds, results["silo"].Milliseconds
					pv, silo, ratios = append(pv, p), append(silo, s), append(ratios, s/p)
					if p < s {
						wins++
					}
				}
				if len(pv) == 0 {
					continue
				}
				fmt.Fprintf(table, "%s\t%s\t%s\t%d\t%s\t%s\t%.2fx\t%d/%d\n", d.Name, phase, mode, len(pv), spread(pv), spread(silo), median(ratios), wins, len(pv))
			}
		}
	}
	fmt.Fprintf(table, "\nSilo/PV is the median of per-round ratios. Largest start skew: %.1f ms.\n", skew)
	return table.Flush()
}

func spread(values []float64) string {
	return fmt.Sprintf("%.1f (%.1f-%.1f)", median(values), slices.Min(values), slices.Max(values))
}

func median(values []float64) float64 {
	sorted := slices.Sorted(slices.Values(values))
	middle := len(sorted) / 2
	if len(sorted)%2 == 1 {
		return sorted[middle]
	}
	return (sorted[middle-1] + sorted[middle]) / 2
}

// generate writes random ASCII. The Silo PoC decodes files as UTF-8, which
// would rewrite and inflate arbitrary random bytes on its side only.
func generate(out string, sizes []int64) error {
	if err := os.Mkdir(out, 0o755); err != nil {
		return err
	}
	var suite []dataset
	for _, size := range sizes {
		name := fmt.Sprintf("ascii-%dKiB", size>>10)
		if size >= 1<<20 {
			name = fmt.Sprintf("ascii-%dMiB", size>>20)
		}
		d := dataset{Name: name, SetID: "cmp-v1-" + name, RawBytes: size}
		prefix := path.Join("testcases", d.SetID)
		d.ManifestKey = path.Join(prefix, "manifest.json")
		dir := filepath.Join(out, "objects", filepath.FromSlash(prefix))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		manifest := loader.Manifest{TestcaseSetID: d.SetID}
		for i, visibility := range []string{"public", "hidden"} {
			id := i + 1
			data, err := bundle(id, size/2, size+int64(id))
			if err != nil {
				return err
			}
			digest := fmt.Sprintf("%x", sha256.Sum256(data))
			if err := os.WriteFile(filepath.Join(dir, digest+".tar.zst"), data, 0o644); err != nil {
				return err
			}
			d.BundleBytes += int64(len(data))
			manifest.Bundles = append(manifest.Bundles, loader.ManifestBundle{ID: visibility, ObjectKey: path.Join(prefix, digest+".tar.zst"), Checksum: "sha256:" + digest})
			manifest.Testcases = append(manifest.Testcases, loader.ManifestTestcase{ID: id, BundleID: visibility, Input: fmt.Sprintf("%d.in", id), Output: fmt.Sprintf("%d.out", id), Hidden: visibility == "hidden", ScoreWeight: 1})
		}
		if err := writeJSON(filepath.Join(dir, "manifest.json"), manifest); err != nil {
			return err
		}
		suite = append(suite, d)
	}
	return writeJSON(filepath.Join(out, "suite.json"), suite)
}

func bundle(id int, rawBytes, seed int64) ([]byte, error) {
	output := []byte("0\n")
	input := make([]byte, rawBytes-int64(len(output)))
	random := rand.New(rand.NewSource(seed))
	random.Read(input)
	for i := range input {
		input[i] = alphabet[input[i]%byte(len(alphabet))]
	}
	var compressed bytes.Buffer
	zw, err := zstd.NewWriter(&compressed, zstd.WithEncoderConcurrency(1))
	if err != nil {
		return nil, err
	}
	tw := tar.NewWriter(zw)
	for _, file := range []struct {
		name string
		body []byte
	}{{fmt.Sprintf("%d.in", id), input}, {fmt.Sprintf("%d.out", id), output}} {
		if err := tw.WriteHeader(&tar.Header{Name: file.name, Mode: 0o440, Size: int64(len(file.body)), Typeflag: tar.TypeReg}); err != nil {
			return nil, err
		}
		if _, err := tw.Write(file.body); err != nil {
			return nil, err
		}
	}
	if err := errors.Join(tw.Close(), zw.Close()); err != nil {
		return nil, err
	}
	return compressed.Bytes(), nil
}

func writeJSON(name string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(name, append(data, '\n'), 0o644)
}
