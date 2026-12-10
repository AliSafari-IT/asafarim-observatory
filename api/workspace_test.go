package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/AliSafari-IT/asafarim-observatory/repository"
)

func TestImportSwitchesWorkspaceAndPersistsSelection(t *testing.T) {
	config := testConfig(t)
	seed(t, config)
	h := handler(t, config)
	newRoot := filepath.Join(t.TempDir(), "other-machine")
	body, err := json.Marshal(repository.Snapshot{
		SchemaVersion: 1, Root: newRoot, ScannedAt: time.Now().UTC(),
		Repositories: []repository.Repository{{Name: "new-app", Path: filepath.Join(newRoot, "new-app"), Branch: "main"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	importSnapshot := func(raw, approval string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/api/workspace/import", strings.NewReader(raw))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Observatory-Import", approval)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	if w := importSnapshot(string(body), ""); w.Code != 404 {
		t.Fatalf("unapproved import: %d", w.Code)
	}
	for _, invalid := range []string{"{}", string(body) + "{}", strings.Repeat("x", repository.MaxSnapshotBytes+1)} {
		if w := importSnapshot(invalid, "approved"); w.Code != 400 {
			t.Fatalf("invalid import: %d %s", w.Code, w.Body)
		}
	}
	if w := request(h, "GET", "/api/snapshot"); !strings.Contains(w.Body.String(), config.Root) {
		t.Fatal("an invalid import changed the active workspace")
	}
	for range 2 {
		if w := importSnapshot(string(body), "approved"); w.Code != 200 {
			t.Fatalf("publish: %d %s", w.Code, w.Body)
		}
	}
	for _, endpoint := range []string{"/api/snapshot", "/api/analysis"} {
		for _, router := range []http.Handler{h, handler(t, config)} {
			w := request(router, "GET", endpoint)
			if w.Code != 200 || !strings.Contains(w.Body.String(), newRoot) || !strings.Contains(w.Body.String(), "new-app") {
				t.Fatalf("%s: %d %s", endpoint, w.Code, w.Body)
			}
		}
	}
	if _, err := repository.Latest(config.History, config.Root); err != nil {
		t.Fatalf("previous history disappeared: %v", err)
	}
	if data, err := os.ReadFile(filepath.Join(config.History, ".active-workspace")); err != nil || string(data) != newRoot {
		t.Fatalf("workspace selection not persisted: %v", err)
	}
}
