package api

import (
	"errors"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sync"

	"github.com/AliSafari-IT/asafarim-observatory/repository"
)

func newWorkspaceRouter(config Config, slot chan struct{}) (http.Handler, error) {
	selection := filepath.Join(config.History, ".active-workspace")
	if root, err := os.ReadFile(selection); err == nil {
		config.Root = string(root)
		if !filepath.IsAbs(config.Root) || filepath.Clean(config.Root) != config.Root {
			return nil, errors.New("invalid saved workspace selection")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	active, err := workspaceHandler(config, slot)
	if err != nil {
		return nil, err
	}
	var workspace sync.RWMutex
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/workspace/import" {
			workspace.RLock()
			defer workspace.RUnlock()
			active.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method != http.MethodPost || r.Header.Get("X-Observatory-Import") != "approved" {
			writeError(w, 404, "not_found", "Unknown endpoint.")
			return
		}
		mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if mediaType != "application/json" {
			writeError(w, 415, "invalid_format", "Choose a JSON snapshot produced by the Observatory collector.")
			return
		}
		snapshot, err := repository.DecodeSnapshot(http.MaxBytesReader(w, r.Body, repository.MaxSnapshotBytes))
		if err != nil {
			writeError(w, 400, "invalid_snapshot", "Snapshot is invalid, too large, or has a future timestamp.")
			return
		}

		if !workspace.TryLock() {
			writeError(w, 409, "workspace_busy", "The workspace is serving another request. Try publishing again shortly.")
			return
		}
		defer workspace.Unlock()
		nextConfig := config
		nextConfig.Root = snapshot.Root
		next, err := workspaceHandler(nextConfig, slot)
		if err != nil {
			writeError(w, 500, "workspace_failed", "Could not load the workspace’s saved summary.")
			return
		}
		if _, err := repository.ImportSnapshot(config.History, snapshot); err != nil {
			writeError(w, 500, "import_failed", "Could not store the snapshot.")
			return
		}
		if err := saveWorkspaceSelection(selection, snapshot.Root); err != nil {
			writeError(w, 500, "selection_failed", "Snapshot saved, but the public workspace could not be switched. Try again.")
			return
		}
		active = next
		writeJSON(w, map[string]string{"root": snapshot.Root})
	}), nil
}

func saveWorkspaceSelection(path, root string) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".workspace-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, writeErr := file.WriteString(root)
	syncErr := file.Sync()
	closeErr := file.Close()
	if err := errors.Join(writeErr, syncErr, closeErr); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}
