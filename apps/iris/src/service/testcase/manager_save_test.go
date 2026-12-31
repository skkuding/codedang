package testcase

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"

	"github.com/skkuding/codedang/apps/iris/src/loader"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"github.com/stretchr/testify/require"
)

type noopLogger struct{}

func (noopLogger) Log(logger.Level, string)                             {}
func (noopLogger) LogWithContext(logger.Level, string, context.Context) {}
func (noopLogger) Panic(message string)                                 { panic(message) }

type memoryDatabase struct {
	testcaseDatabase
	lastId  int
	pending []int
	active  []int
}

func (d *memoryDatabase) SavePending(_ context.Context, elements []loader.ElementIn) ([]int, error) {
	var ids []int
	for range elements {
		d.lastId++
		ids = append(ids, d.lastId)
	}
	d.pending = ids
	return ids, nil
}

func (d *memoryDatabase) Activate(_ context.Context, _ int, ids []int) error {
	d.active, d.pending = ids, nil
	return nil
}

func (d *memoryDatabase) DeletePending(context.Context, []int) ([]int, error) {
	deleted := d.pending
	d.pending = nil
	return deleted, nil
}

func (d *memoryDatabase) GetActiveIds(context.Context, string) ([]int, error) {
	return d.active, nil
}

type memoryStore struct {
	mu      sync.Mutex
	objects map[int]loader.ElementOut
	onPut   func(id int) error
}

func (s *memoryStore) Put(_ context.Context, _ int, id int, element loader.ElementIn) error {
	if s.onPut != nil {
		if err := s.onPut(id); err != nil {
			return err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.objects[id] = loader.ElementOut{Id: id, In: element.In, Out: element.Out}
	return nil
}

func (s *memoryStore) Get(_ string, ids []int) ([]loader.ElementOut, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var result []loader.ElementOut
	for _, id := range ids {
		object, ok := s.objects[id]
		if !ok {
			return nil, fmt.Errorf("object %d not found", id)
		}
		result = append(result, object)
	}
	return result, nil
}

func (s *memoryStore) Delete(_ context.Context, _ int, ids []int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, id := range ids {
		delete(s.objects, id)
	}
	return nil
}

// newSavedManager returns a manager whose problem already has testcase 1 active.
func newSavedManager(t *testing.T) (*testcaseManager, *memoryStore, Testcase) {
	t.Helper()
	store := &memoryStore{objects: map[int]loader.ElementOut{}}
	manager := &testcaseManager{database: &memoryDatabase{}, s3Manager: store, logger: noopLogger{}}

	_, err := manager.SaveTestcase(context.Background(), "42", false, []loader.ElementIn{{In: "old", Out: "old"}})
	require.NoError(t, err)

	return manager, store, Testcase{Elements: []loader.ElementOut{{Id: 1, In: "old", Out: "old"}}}
}

func TestGetTestcase_DuringUpload(t *testing.T) {
	manager, store, old := newSavedManager(t)
	var got Testcase
	var readErr error
	store.onPut = func(int) error {
		got, readErr = manager.GetTestcase(context.Background(), "42", ALL)
		return nil
	}

	_, err := manager.SaveTestcase(context.Background(), "42", false, []loader.ElementIn{{In: "new", Out: "new"}})

	require.NoError(t, err)
	require.NoError(t, readErr)
	require.Equal(t, old, got)
}

func TestGetTestcase_AfterUploadFailure(t *testing.T) {
	manager, store, old := newSavedManager(t)
	store.onPut = func(id int) error {
		if id == 3 {
			return errors.New("upload failed")
		}
		return nil
	}

	_, err := manager.SaveTestcase(context.Background(), "42", false, []loader.ElementIn{{In: "a"}, {In: "b"}})
	require.ErrorContains(t, err, "upload failed")

	got, err := manager.GetTestcase(context.Background(), "42", ALL)
	require.NoError(t, err)
	require.Equal(t, old, got)
	require.NotContains(t, store.objects, 2)
}

func TestGetTestcase_AfterReplacement(t *testing.T) {
	manager, store, _ := newSavedManager(t)

	_, err := manager.SaveTestcase(context.Background(), "42", false, []loader.ElementIn{{In: "new", Out: "new"}})
	require.NoError(t, err)

	got, err := manager.GetTestcase(context.Background(), "42", ALL)
	require.NoError(t, err)
	require.Equal(t, Testcase{Elements: []loader.ElementOut{{Id: 2, In: "new", Out: "new"}}}, got)
	require.Contains(t, store.objects, 1)
}
