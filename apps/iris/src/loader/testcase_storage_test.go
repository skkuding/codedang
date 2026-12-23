package loader_test

import (
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/skkuding/codedang/apps/iris/src/loader"
	"github.com/skkuding/codedang/apps/iris/src/service/testcase"
	"github.com/stretchr/testify/require"
)

func TestInputOutputStorage(t *testing.T) {
	type object struct{ body, tag string }
	objects := map[string]object{"/cases/5/17.in": {"private", "hidden=true"}}
	var mu sync.Mutex
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		key := r.URL.Path
		switch r.Method {
		case http.MethodHead:
			return
		case http.MethodPut:
			data, err := io.ReadAll(r.Body)
			if err != nil {
				http.Error(w, "read failed", 400)
				return
			}
			objects[key] = object{string(data), r.Header.Get("X-Amz-Tagging")}
		case http.MethodGet:
			obj, ok := objects[key]
			if !ok {
				http.NotFound(w, r)
				return
			}
			if r.URL.Query().Has("tagging") {
				fmt.Fprintf(w, "<Tagging><TagSet><Tag><Key>hidden</Key><Value>%t</Value></Tag></TagSet></Tagging>", obj.tag == "hidden=true")
				return
			}
			io.WriteString(w, obj.body)
		default:
			http.Error(w, "unexpected request", 405)
		}
	}))
	defer server.Close()
	t.Setenv("AWS_PROFILE", "")
	t.Setenv("AWS_DEFAULT_PROFILE", "")
	t.Setenv("AWS_ACCESS_KEY_ID", "test")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "test")
	t.Setenv("MINIO_ENDPOINT_URL", server.URL)
	s3, err := loader.NewS3Manager("cases")
	require.NoError(t, err)
	db, mock, ctx := loader.NewSaveTest(t)
	manager := testcase.NewTestcaseManager(s3, db, nil)
	mock.ExpectBegin()
	for i, id := range []int{41, 82} {
		mock.ExpectQuery(loader.SaveInsertSQL).WithArgs(5, false, i+1, sqlmock.AnyArg()).WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(id))
	}
	mock.ExpectCommit()
	ids, err := manager.SaveInputs(ctx, "5", false, []loader.ElementIn{{Id: 1, In: "A"}, {Id: 2, In: "B"}})
	require.NoError(t, err)
	require.Equal(t, []int{41, 82}, ids)
	snapshot := func() map[string]object {
		mu.Lock()
		defer mu.Unlock()
		return maps.Clone(objects)
	}
	expected := map[string]object{"/cases/5/17.in": {"private", "hidden=true"}, "/cases/5/41.in": {"A", "hidden=false"}, "/cases/5/82.in": {"B", "hidden=false"}}
	require.Equal(t, expected, snapshot())
	inputs, err := manager.GetInputs(ctx, 5, []int{82, 17, 41}, testcase.PUBLIC_ONLY)
	require.NoError(t, err)
	require.Equal(t, []loader.ElementOut{{Id: 82, In: "B"}, {Id: 41, In: "A"}}, inputs.Elements)
	hidden, err := manager.GetInputs(ctx, 5, []int{41, 17}, testcase.HIDDEN_ONLY)
	require.NoError(t, err)
	require.Equal(t, []loader.ElementOut{{Id: 17, In: "private", Hidden: true}}, hidden.Elements)
	require.NoError(t, manager.SaveOutput(ctx, 5, 82, "B answer", false))
	expected["/cases/5/82.out"] = object{"B answer", "hidden=false"}
	require.Equal(t, expected, snapshot())
	require.NoError(t, manager.SaveOutput(ctx, 5, 17, "private answer", true))
	expected["/cases/5/17.out"] = object{"private answer", "hidden=true"}
	require.Equal(t, expected, snapshot())
}

func TestInvalidTestcaseStorageRequests(t *testing.T) {
	manager := testcase.NewTestcaseManager(nil, nil, nil)
	_, err := manager.SaveInputs(t.Context(), "5", false, nil)
	require.ErrorContains(t, err, "must not be empty")
	_, err = manager.SaveInputs(t.Context(), "0", false, []loader.ElementIn{{In: "A"}})
	require.ErrorContains(t, err, "invalid problemId")
	for _, ids := range [][]int{nil, {0}, {4, 4}} {
		_, err = manager.GetInputs(t.Context(), 5, ids, testcase.ALL)
		require.Error(t, err)
	}
	require.Error(t, manager.SaveOutput(t.Context(), 5, 0, "", false))
}
