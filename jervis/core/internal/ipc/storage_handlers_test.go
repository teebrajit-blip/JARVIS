package ipc

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/jervis/jervis/core/internal/logging"
	"github.com/jervis/jervis/core/internal/schema"
	"github.com/jervis/jervis/core/internal/storage"
)

func newStorageServer(t *testing.T) string {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	srv, err := New(Config{
		Token:        testToken,
		Origins:      []string{testOrigin},
		Version:      "test",
		Logger:       logging.Discard(),
		PingInterval: time.Minute,
		Storage:      store,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	ts := newHTTPTestServer(t, srv)
	return ts
}

func newHTTPTestServer(t *testing.T, srv *Server) string {
	t.Helper()
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return "ws" + ts.URL[4:] + "/ws"
}

func storageProject(name string) map[string]any {
	return map[string]any{
		"schemaVersion": 1,
		"id":            "project-ipc-1",
		"name":          name,
		"appVersion":    "0.1.0",
		"savedAt":       "2026-01-02T03:04:05Z",
		"scene": map[string]any{
			"schemaVersion": 1,
			"id":            "scene-ipc-1",
			"name":          name,
			"unit":          "mm",
			"objects":       []any{},
			"createdAt":     "2026-01-02T03:00:00Z",
			"updatedAt":     "2026-01-02T03:04:05Z",
		},
	}
}

func callStorage(t *testing.T, conn *websocket.Conn, ctx context.Context, id, method string, params any) schema.ResponseEnvelope {
	t.Helper()
	req := schema.RequestEnvelope{ID: id, Method: method}
	if params != nil {
		raw, err := json.Marshal(params)
		if err != nil {
			t.Fatal(err)
		}
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		var values map[string]any
		if err := decoder.Decode(&values); err != nil {
			t.Fatal(err)
		}
		req.Params = values
	}
	payload, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	if err := conn.Write(ctx, websocket.MessageText, payload); err != nil {
		t.Fatalf("write %s: %v", method, err)
	}
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("read %s: %v", method, err)
		}
		var probe struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(data, &probe) == nil && probe.ID == "" {
			// Server events can interleave with the response.
			continue
		}
		var resp schema.ResponseEnvelope
		if err := json.Unmarshal(data, &resp); err != nil {
			t.Fatalf("decode %s: %v", method, err)
		}
		if resp.ID != id {
			t.Fatalf("%s: id = %q, want %q", method, resp.ID, id)
		}
		return resp
	}
}

func TestProjectSaveOpenListOverIPC(t *testing.T) {
	url := newStorageServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	conn, _, err := dial(t, url+"?token="+testToken, testOrigin)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "")
	if _, _, err := conn.Read(ctx); err != nil { // status event
		t.Fatal(err)
	}

	project := storageProject("Round trip")
	resp := callStorage(t, conn, ctx, "save-1", "project.save", map[string]any{"project": project})
	if resp.Error != nil {
		t.Fatalf("project.save: %+v", resp.Error)
	}

	resp = callStorage(t, conn, ctx, "open-1", "project.open", map[string]any{"id": "project-ipc-1"})
	if resp.Error != nil {
		t.Fatalf("project.open: %+v", resp.Error)
	}
	var opened struct {
		ID      string          `json:"id"`
		Name    string          `json:"name"`
		Path    string          `json:"path"`
		Project json.RawMessage `json:"project"`
	}
	raw, _ := json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &opened); err != nil {
		t.Fatal(err)
	}
	if opened.Name != "Round trip" || opened.ID != "project-ipc-1" {
		t.Fatalf("opened = %+v", opened)
	}
	if _, err := os.Stat(opened.Path); err != nil {
		t.Fatalf("project file missing: %v", err)
	}

	resp = callStorage(t, conn, ctx, "list-1", "project.list", nil)
	if resp.Error != nil {
		t.Fatalf("project.list: %+v", resp.Error)
	}
	var listed struct {
		Projects []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"projects"`
	}
	raw, _ = json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed.Projects) != 1 || listed.Projects[0].ID != "project-ipc-1" {
		t.Fatalf("projects = %+v", listed.Projects)
	}
}

func TestExportWriteRejectsMissingDataAndWritesBytes(t *testing.T) {
	url := newStorageServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	conn, _, err := dial(t, url+"?token="+testToken, testOrigin)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "")
	if _, _, err := conn.Read(ctx); err != nil {
		t.Fatal(err)
	}

	resp := callStorage(t, conn, ctx, "export-0", "export.write", map[string]any{"filename": "empty.png"})
	if resp.Error == nil || resp.Error.Code != CodeInvalidParams {
		t.Fatalf("expected invalid params, got %+v", resp.Error)
	}

	// encoding/json encodes []byte as base64, which is what the webview sends.
	resp = callStorage(t, conn, ctx, "export-1", "export.write", map[string]any{
		"filename": "cube.glb",
		"data":     []byte("glTF-bytes"),
	})
	if resp.Error != nil {
		t.Fatalf("export.write: %+v", resp.Error)
	}
	var written struct {
		Path  string `json:"path"`
		Bytes int    `json:"bytes"`
	}
	raw, _ := json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &written); err != nil {
		t.Fatal(err)
	}
	if written.Bytes != 10 || filepath.Base(written.Path) != "cube.glb" {
		t.Fatalf("written = %+v", written)
	}
	data, err := os.ReadFile(written.Path)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "glTF-bytes" {
		t.Fatalf("data = %q", data)
	}
}
