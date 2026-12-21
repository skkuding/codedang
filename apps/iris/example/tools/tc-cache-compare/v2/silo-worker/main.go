// Command silo-worker is a Go version of the Silo PoC loader, used only by the
// second comparison so that both sides run on the same runtime. It follows the
// steps and order of the PoC's createLoader, and additionally caches the
// manifest in Silo, as the PV PoC does on disk.
package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/skkuding/codedang/apps/iris/src/loader"
	"golang.org/x/sys/unix"
)

// request and result are the protocol of the compare command.
type request struct {
	CacheID     string  `json:"cacheId"`
	SetID       string  `json:"testcaseSetId"`
	ManifestKey string  `json:"manifestKey"`
	StartAtMs   float64 `json:"startAtMs"`
}

type result struct {
	StartedAtMs   float64 `json:"startedAtMs"`
	Milliseconds  float64 `json:"milliseconds"`
	RawBytes      int     `json:"rawBytes"`
	ContentSHA256 string  `json:"contentSha256"`
	BundleGets    int     `json:"bundleGets"`
	BundleBytes   int64   `json:"bundleBytes"`
}

type element struct {
	id      int
	in, out string
}

// cache is one Silo bucket. Each cacheId is a new bucket, so it starts empty.
type cache struct {
	client *s3.Client
	bucket string
}

func (c cache) get(ctx context.Context, key string) ([]byte, error) {
	object, err := c.client.GetObject(ctx, &s3.GetObjectInput{Bucket: &c.bucket, Key: &key})
	if err != nil {
		return nil, err
	}
	defer object.Body.Close()
	data := make([]byte, aws.ToInt64(object.ContentLength))
	if _, err := io.ReadFull(object.Body, data); err != nil {
		return nil, err
	}
	// Reading to EOF lets the connection be reused.
	_, err = io.Copy(io.Discard, object.Body)
	return data, err
}

func (c cache) put(ctx context.Context, key string, body io.Reader) error {
	_, err := c.client.PutObject(ctx, &s3.PutObjectInput{Bucket: &c.bucket, Key: &key, Body: body})
	return err
}

func missing(err error) bool {
	var noSuchKey *types.NoSuchKey
	return errors.As(err, &noSuchKey)
}

func (c cache) manifest(ctx context.Context, origin loader.BundleSource, r request) (*loader.Manifest, error) {
	key := fmt.Sprintf("manifests/%x.json", sha256.Sum256([]byte(r.ManifestKey)))
	data, err := c.get(ctx, key)
	if err == nil {
		manifest, err := loader.ParseManifest(data)
		if err != nil {
			return nil, err
		}
		if manifest.TestcaseSetID != r.SetID {
			return nil, errors.New("manifest version mismatch")
		}
		return manifest, nil
	}
	if !missing(err) {
		return nil, err
	}
	manifest, err := loader.LoadManifest(ctx, origin, r.ManifestKey, r.SetID)
	if err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(manifest)
	if err != nil {
		return nil, err
	}
	return manifest, c.put(ctx, key, strings.NewReader(string(encoded)))
}

// install unpacks a bundle to a temporary directory and uploads its files.
// ready.json goes last, so an interrupted install is never taken for a hit.
func (c cache) install(ctx context.Context, origin loader.BundleSource, manifest *loader.Manifest, bundle loader.ManifestBundle, prefix string) error {
	tmp, err := os.MkdirTemp("", "tc-install-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	dir, err := loader.InstallBundle(ctx, tmp, origin, *manifest, bundle.ID)
	if err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		file, err := os.Open(filepath.Join(dir, entry.Name()))
		if err != nil {
			return err
		}
		err = c.put(ctx, prefix+"/files/"+entry.Name(), file)
		file.Close()
		if err != nil {
			return err
		}
	}
	return c.put(ctx, prefix+"/ready.json", strings.NewReader(`{"checksum":"`+bundle.Checksum+`"}`))
}

func (c cache) load(ctx context.Context, origin loader.BundleSource, r request) ([]element, error) {
	manifest, err := c.manifest(ctx, origin, r)
	if err != nil {
		return nil, err
	}
	prefixes := map[string]string{}
	for _, bundle := range manifest.Bundles {
		digest := strings.TrimPrefix(bundle.Checksum, "sha256:")
		prefix := "sha256/" + digest[:2] + "/" + digest
		prefixes[bundle.ID] = prefix
		_, err := c.get(ctx, prefix+"/ready.json")
		if missing(err) {
			err = c.install(ctx, origin, manifest, bundle, prefix)
		}
		if err != nil {
			return nil, err
		}
	}
	var elements []element
	for _, tc := range manifest.Testcases {
		files := prefixes[tc.BundleID] + "/files/"
		in, err := c.get(ctx, files+tc.Input)
		if err != nil {
			return nil, err
		}
		out, err := c.get(ctx, files+tc.Output)
		if err != nil {
			return nil, err
		}
		elements = append(elements, element{tc.ID, string(in), string(out)})
	}
	return elements, nil
}

// countingSource counts origin requests; a hit must make none.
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
	return countingBody{body, &s.bytes}, nil
}

type countingBody struct {
	io.ReadCloser
	total *int64
}

func (b countingBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	*b.total += int64(n)
	return n, err
}

// monotonicMs reads the clock shared with the coordinator and the PV worker.
func monotonicMs() float64 {
	var now unix.Timespec
	if err := unix.ClockGettime(unix.CLOCK_MONOTONIC, &now); err != nil {
		panic(err)
	}
	return float64(now.Nano()) / 1e6
}

func run(ctx context.Context, c cache, origin loader.BundleSource, r request) (any, error) {
	counted := &countingSource{source: origin}
	time.Sleep(time.Duration((r.StartAtMs - monotonicMs()) * float64(time.Millisecond)))
	startedAt := monotonicMs()
	start := time.Now()
	elements, err := c.load(ctx, counted, r)
	elapsed := time.Since(start)
	if err != nil {
		return nil, err
	}
	if counted.gets == 0 && counted.opens != 0 {
		return nil, fmt.Errorf("hit made %d origin requests", counted.opens)
	}
	got := result{
		StartedAtMs:  startedAt,
		Milliseconds: float64(elapsed) / float64(time.Millisecond),
		BundleGets:   counted.gets,
		BundleBytes:  counted.bytes,
	}
	hash := sha256.New()
	for _, e := range elements {
		got.RawBytes += len(e.in) + len(e.out)
		fmt.Fprintf(hash, "%d:%d:%d:", e.id, len(e.in), len(e.out))
		io.WriteString(hash, e.in)  //nolint:errcheck
		io.WriteString(hash, e.out) //nolint:errcheck
	}
	got.ContentSHA256 = fmt.Sprintf("%x", hash.Sum(nil))
	return got, nil
}

// createBucket retries because Silo can refuse requests just after it starts.
func createBucket(ctx context.Context, c cache) error {
	var err error
	for range 4 {
		_, err = c.client.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: &c.bucket})
		var owned *types.BucketAlreadyOwnedByYou
		if err == nil || errors.As(err, &owned) {
			return nil
		}
		fmt.Fprintln(os.Stderr, "retry create:", err)
		time.Sleep(300 * time.Millisecond)
	}
	return err
}

func main() {
	origin, err := loader.NewS3DataSource(os.Getenv("ORIGIN_S3_BUCKET"))
	if err != nil {
		panic(err)
	}
	client := s3.New(s3.Options{
		Region:       "us-east-1",
		BaseEndpoint: aws.String(os.Getenv("CACHE_S3_ENDPOINT")),
		UsePathStyle: true,
		Credentials: aws.CredentialsProviderFunc(func(context.Context) (aws.Credentials, error) {
			return aws.Credentials{AccessKeyID: os.Getenv("SILO_ROOT_USER"), SecretAccessKey: os.Getenv("SILO_ROOT_PASSWORD")}, nil
		}),
	})
	http.HandleFunc("GET /healthz", func(http.ResponseWriter, *http.Request) {})
	handle := func(route string, action func(context.Context, cache, request) (any, error)) {
		http.HandleFunc("POST "+route, func(w http.ResponseWriter, h *http.Request) {
			var r request
			if err := json.NewDecoder(h.Body).Decode(&r); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			response, err := action(h.Context(), cache{client, r.CacheID}, r)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			json.NewEncoder(w).Encode(response) //nolint:errcheck
		})
	}
	// Untimed requests leave open connections to the origin and to Silo.
	warm := func(ctx context.Context, c cache, r request) (any, error) {
		if _, err := loader.LoadManifest(ctx, origin, r.ManifestKey, r.SetID); err != nil {
			return nil, err
		}
		_, err := client.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: &c.bucket})
		return struct{}{}, err
	}
	handle("/warm", warm)
	handle("/prepare", func(ctx context.Context, c cache, r request) (any, error) {
		if err := createBucket(ctx, c); err != nil {
			return nil, err
		}
		return warm(ctx, c, r)
	})
	handle("/run", func(ctx context.Context, c cache, r request) (any, error) {
		return run(ctx, c, origin, r)
	})
	panic(http.ListenAndServe(os.Getenv("ADDR"), nil))
}
