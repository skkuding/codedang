package loader

import (
	"context"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

type S3Manager struct {
	client *s3.Client
	bucket string
}

func NewS3Manager(bucket string) (*S3Manager, error) {
	endpoint := os.Getenv("MINIO_ENDPOINT_URL")
	if endpoint != "" {
		// When running with MinIO, static env credentials are used.
		// Clearing profile variables prevents AWS SDK from failing on missing shared profiles (e.g. root env).
		_ = os.Unsetenv("AWS_PROFILE")
		_ = os.Unsetenv("AWS_DEFAULT_PROFILE")
	}

	cfg, err := config.LoadDefaultConfig(context.TODO(), config.WithRegion("ap-northeast-2"))
	if err != nil {
		return nil, fmt.Errorf("failed to load AWS config: %w", err)
	}

	client := s3.NewFromConfig(cfg, func(o *s3.Options) {
		// endpoint is only needed when using MinIO
		// For AWS S3, this environment variable should be empty
		if endpoint != "" {
			o.UsePathStyle = true
			o.BaseEndpoint = &endpoint
		}
	})

	// Check if bucket exists
	_, err = client.HeadBucket(context.TODO(), &s3.HeadBucketInput{
		Bucket: aws.String(bucket),
	})
	if err != nil {
		return nil, fmt.Errorf("cannot access S3 bucket <%s>: %w", bucket, err)
	}
	return &S3Manager{client: client, bucket: bucket}, nil
}

func (s *S3Manager) Get(problemId string) ([]ElementOut, error) {
	output, err := s.client.ListObjectsV2(context.TODO(), &s3.ListObjectsV2Input{
		Bucket: aws.String(s.bucket),
		Prefix: aws.String(problemId + "/"),
	})
	if err != nil {
		return nil, fmt.Errorf("failed to list objects: %w", err)
	}

	// Assume that the directory structure of the S3 bucket is as follows:
	// <problemId>/
	//   ├── <testcaseId>.in
	//   ├── <testcaseId>.out
	//   └── ...
	//
	// Since ElementOut contains input and output both, we need to read both at the same time
	// and return them as a single element. For this, we will parse file names and get the list
	// of testcaseIds.
	var testcaseIds []string
	for _, obj := range output.Contents {
		if obj.Key != nil {
			// filename: <problemId>/<testcaseId>.in
			fileName := *obj.Key
			if len(fileName) > 3 && fileName[len(fileName)-3:] == ".in" {
				id := fileName[len(problemId)+1 : len(fileName)-3]
				testcaseIds = append(testcaseIds, id)
			}
		}
	}

	if len(testcaseIds) == 0 {
		return nil, fmt.Errorf("no testcases found for problemId: %s", problemId)
	}

	resultChan := make(chan ElementOut, len(testcaseIds))
	errChan := make(chan error, len(testcaseIds))

	// Process each testcase in a goroutine
	for _, id := range testcaseIds {
		go func(id string, resultChan chan<- ElementOut, errChan chan<- error) {
			inKey := problemId + "/" + id + ".in"
			outKey := problemId + "/" + id + ".out"

			outputInFile, err := s.client.GetObject(context.TODO(), &s3.GetObjectInput{
				Bucket: aws.String(s.bucket),
				Key:    aws.String(inKey),
			})
			if err != nil {
				errChan <- err
				return
			}
			defer outputInFile.Body.Close()

			outputOutFile, err := s.client.GetObject(context.TODO(), &s3.GetObjectInput{
				Bucket: aws.String(s.bucket),
				Key:    aws.String(outKey),
			})
			if err != nil {
				errChan <- err
				return
			}
			defer outputOutFile.Body.Close()

			bodyIn, err := io.ReadAll(outputInFile.Body)
			if err != nil {
				errChan <- err
				return
			}

			bodyOut, err := io.ReadAll(outputOutFile.Body)
			if err != nil {
				errChan <- err
				return
			}

			idInt, err := strconv.Atoi(id)
			if err != nil {
				errChan <- fmt.Errorf("failed to convert id to int: %w", err)
				return
			}

			outputInTags, err := s.client.GetObjectTagging(context.TODO(), &s3.GetObjectTaggingInput{
				Bucket: aws.String(s.bucket),
				Key:    aws.String(inKey),
			})
			if err != nil {
				errChan <- fmt.Errorf("failed to get tags for %s: %w", inKey, err)
				return
			}

			isHidden := false
			for _, tag := range outputInTags.TagSet {
				if *tag.Key == "hidden" && *tag.Value == "true" {
					isHidden = true
					break
				}
			}

			resultChan <- ElementOut{
				Id:     idInt,
				In:     string(bodyIn),
				Out:    string(bodyOut),
				Hidden: isHidden,
			}
		}(id, resultChan, errChan)
	}

	var results []ElementOut
	var errs []error

	for range testcaseIds {
		select {
		case elem := <-resultChan:
			results = append(results, elem)
		case err := <-errChan:
			errs = append(errs, err)
		}
	}

	if len(errs) > 0 {
		return nil, fmt.Errorf("errors occurred while processing testcases: %v", errs)
	}

	return results, nil
}

// upload is a single S3 object written by Put.
type upload struct {
	key  string
	body string
}

// Put uploads a single testcase's .in/.out pair under <problemId>/<id>.in and
// <problemId>/<id>.out, tagging both objects with hidden=<true|false>. Get reads
// this same tag to determine ElementOut.Hidden, so the tag must always be set —
// the admin backend's testcase.service.ts::createTestcases follows the same convention.
func (s *S3Manager) Put(ctx context.Context, problemId int, id int, element ElementIn) error {
	tagging := "hidden=false"
	if element.Hidden {
		tagging = "hidden=true"
	}

	uploads := []upload{
		{key: fmt.Sprintf("%d/%d.in", problemId, id), body: element.In},
		{key: fmt.Sprintf("%d/%d.out", problemId, id), body: element.Out},
	}

	// Same goroutine + buffered channel pattern as Get above.
	errChan := make(chan error, len(uploads))
	for _, u := range uploads {
		go func(u upload, errChan chan<- error) {
			_, err := s.client.PutObject(ctx, &s3.PutObjectInput{
				Bucket:  aws.String(s.bucket),
				Key:     aws.String(u.key),
				Body:    strings.NewReader(u.body),
				Tagging: aws.String(tagging),
			})
			errChan <- err
		}(u, errChan)
	}

	var errs []error
	for range uploads {
		if err := <-errChan; err != nil {
			errs = append(errs, err)
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("failed to upload testcase %d/%d: %v", problemId, id, errs)
	}
	return nil
}

// deleteObjectsBatchSize is the maximum number of keys S3 DeleteObjects accepts per request.
const deleteObjectsBatchSize = 1000

// Delete removes the <problemId>/<id>.in and <problemId>/<id>.out objects written by Put.
// Keys that do not exist are not an error, so it is safe to call for partially uploaded ids.
func (s *S3Manager) Delete(ctx context.Context, problemId int, ids []int) error {
	objects := make([]types.ObjectIdentifier, 0, len(ids)*2)
	for _, id := range ids {
		for _, ext := range []string{"in", "out"} {
			objects = append(objects, types.ObjectIdentifier{
				Key: aws.String(fmt.Sprintf("%d/%d.%s", problemId, id, ext)),
			})
		}
	}

	var errs []error
	for start := 0; start < len(objects); start += deleteObjectsBatchSize {
		end := min(start+deleteObjectsBatchSize, len(objects))
		output, err := s.client.DeleteObjects(ctx, &s3.DeleteObjectsInput{
			Bucket: aws.String(s.bucket),
			Delete: &types.Delete{
				Objects: objects[start:end],
				Quiet:   aws.Bool(true),
			},
		})
		if err != nil {
			errs = append(errs, err)
			continue
		}
		for _, e := range output.Errors {
			errs = append(errs, fmt.Errorf("%s: %s", aws.ToString(e.Key), aws.ToString(e.Message)))
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("failed to delete testcases of problem %d: %v", problemId, errs)
	}
	return nil
}

// GetInput reads only the requested testcase's input and hidden tag.
func (s *S3Manager) GetInput(
	ctx context.Context,
	problemId int,
	testcaseId int,
) (ElementOut, error) {
	key := fmt.Sprintf("%d/%d.in", problemId, testcaseId)

	object, err := s.client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(s.bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		return ElementOut{}, fmt.Errorf("get input %s: %w", key, err)
	}
	defer object.Body.Close()

	body, err := io.ReadAll(object.Body)
	if err != nil {
		return ElementOut{}, fmt.Errorf("read input %s: %w", key, err)
	}

	tags, err := s.client.GetObjectTagging(ctx, &s3.GetObjectTaggingInput{
		Bucket: aws.String(s.bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		return ElementOut{}, fmt.Errorf("get input tags %s: %w", key, err)
	}

	hidden := false
	for _, tag := range tags.TagSet {
		if aws.ToString(tag.Key) == "hidden" &&
			aws.ToString(tag.Value) == "true" {
			hidden = true
			break
		}
	}

	return ElementOut{
		Id:     testcaseId,
		In:     string(body),
		Hidden: hidden,
	}, nil
}

// PutInput writes only the input of a newly allocated testcase.
func (s *S3Manager) PutInput(
	ctx context.Context,
	problemId int,
	testcaseId int,
	input string,
	hidden bool,
) error {
	key := fmt.Sprintf("%d/%d.in", problemId, testcaseId)
	tagging := "hidden=false"
	if hidden {
		tagging = "hidden=true"
	}

	_, err := s.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:  aws.String(s.bucket),
		Key:     aws.String(key),
		Body:    strings.NewReader(input),
		Tagging: aws.String(tagging),
	})
	if err != nil {
		return fmt.Errorf("put input %s: %w", key, err)
	}

	return nil
}

// PutOutput writes only the output of an existing testcase.
func (s *S3Manager) PutOutput(
	ctx context.Context,
	problemId int,
	testcaseId int,
	output string,
	hidden bool,
) error {
	key := fmt.Sprintf("%d/%d.out", problemId, testcaseId)
	tagging := "hidden=false"
	if hidden {
		tagging = "hidden=true"
	}

	_, err := s.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:  aws.String(s.bucket),
		Key:     aws.String(key),
		Body:    strings.NewReader(output),
		Tagging: aws.String(tagging),
	})
	if err != nil {
		return fmt.Errorf("put output %s: %w", key, err)
	}

	return nil
}
