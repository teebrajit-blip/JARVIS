package storage

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func sampleProject(name string) []byte {
	project := map[string]any{
		"schemaVersion": 1,
		"id":            "project-test-1",
		"name":          name,
		"appVersion":    "0.1.0",
		"savedAt":       "2026-01-02T03:04:05Z",
		"scene": map[string]any{
			"schemaVersion": 1,
			"id":            "scene-1",
			"name":          name,
			"unit":          "mm",
			"objects": []any{
				map[string]any{
					"id":   "obj-1",
					"name": "Möbius band",
					"type": "mobius",
					"params": map[string]any{
						"radius":    map[string]any{"value": 60.0, "unit": "mm"},
						"width":     map[string]any{"value": 22.0, "unit": "mm"},
						"thickness": map[string]any{"value": 1.2, "unit": "mm"},
						"twists":    map[string]any{"value": 1.0, "unit": "mm"},
					},
					"appearance": map[string]any{
						"opacity":       0.65,
						"wireframe":     false,
						"showVertices":  true,
						"showEdges":     true,
						"showDiagonals": false,
					},
					"transform": map[string]any{
						"position": []float64{10, 2, -3},
						"rotation": []float64{0, 45, 0},
						"scale":    []float64{1, 1, 1},
					},
					"createdAt": "2026-01-02T03:00:00Z",
				},
			},
			"createdAt": "2026-01-02T03:00:00Z",
			"updatedAt": "2026-01-02T03:04:05Z",
		},
		"camera": map[string]any{
			"position": []float64{160, 130, 190},
			"target":   []float64{0, 0, 0},
		},
	}
	data, err := json.MarshalIndent(project, "", "  ")
	if err != nil {
		panic(err)
	}
	return append(data, '\n')
}

func openTestStore(t *testing.T) *Store {
	t.Helper()
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

func TestSaveOpenRoundTripIsByteIdentical(t *testing.T) {
	store := openTestStore(t)
	project := sampleProject("Möbius study")

	saved, err := store.Save(project)
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if saved.ID != "project-test-1" || saved.Name != "Möbius study" {
		t.Fatalf("unexpected metadata: %+v", saved)
	}

	opened, err := store.Open("project-test-1")
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if string(opened.Project) != string(project) {
		t.Fatalf("project bytes changed:\nwant %s\ngot  %s", project, opened.Project)
	}
	if opened.SavedAt != "2026-01-02T03:04:05Z" {
		t.Fatalf("savedAt = %q", opened.SavedAt)
	}

	projects, err := store.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(projects) != 1 || projects[0].ID != "project-test-1" {
		t.Fatalf("unexpected list: %+v", projects)
	}
}

func TestSavePrettyPrintsACompactProject(t *testing.T) {
	store := openTestStore(t)
	var compact bytes.Buffer
	if err := json.Compact(&compact, sampleProject("Compact")); err != nil {
		t.Fatal(err)
	}
	saved, err := store.Save(compact.Bytes())
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if saved.Bytes == compact.Len() {
		t.Fatalf("Bytes = %d, expected the on-disk pretty-printed size", saved.Bytes)
	}

	path := filepath.Join(store.Root(), "projects", "project-test-1", "project.jervis")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(string(data), "{\n  \"") || !strings.HasSuffix(string(data), "\n") {
		t.Fatalf("project file is not two-space pretty JSON with a trailing newline:\n%s", data)
	}
	if saved.Bytes != len(data) {
		t.Fatalf("Bytes = %d, file has %d", saved.Bytes, len(data))
	}
	opened, err := store.Open("project-test-1")
	if err != nil {
		t.Fatal(err)
	}
	if string(opened.Project) != string(data) {
		t.Fatal("Open did not return the stored bytes")
	}
}

func TestSaveKeepsPreviousVersionAsBackup(t *testing.T) {
	store := openTestStore(t)
	path := filepath.Join(store.Root(), "projects", "project-test-1", "project.jervis")

	if _, err := store.Save(sampleProject("First")); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Save(sampleProject("Second")); err != nil {
		t.Fatal(err)
	}
	backup, err := os.ReadFile(path + ".bak")
	if err != nil {
		t.Fatalf("read backup: %v", err)
	}
	var header struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(backup, &header); err != nil {
		t.Fatal(err)
	}
	if header.Name != "First" {
		t.Fatalf("backup holds %q, want First", header.Name)
	}
}

func TestInvalidProjectIsRejectedBeforeWriting(t *testing.T) {
	store := openTestStore(t)
	if _, err := store.Save([]byte(`{"schemaVersion":1}`)); !errors.Is(err, ErrInvalidProject) {
		t.Fatalf("expected ErrInvalidProject, got %v", err)
	}
	entries, err := os.ReadDir(filepath.Join(store.Root(), "projects"))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("invalid save created files: %d", len(entries))
	}
}

func TestUnsafeIDsCannotEscapeTheProjectsDirectory(t *testing.T) {
	store := openTestStore(t)
	project := strings.Replace(string(sampleProject("Escape")), "project-test-1", "../../escape", 1)
	if _, err := store.Save([]byte(project)); !errors.Is(err, ErrInvalidProject) {
		t.Fatalf("expected ErrInvalidProject, got %v", err)
	}
	// A separator is equally unsafe; nothing may be written outside projects/.
	project = strings.Replace(string(sampleProject("Safe")), "project-test-1", "a/b", 1)
	if _, err := store.Save([]byte(project)); !errors.Is(err, ErrInvalidProject) {
		t.Fatalf("expected ErrInvalidProject for a separator, got %v", err)
	}
	entries, err := os.ReadDir(filepath.Join(store.Root(), "projects"))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("unsafe save created files: %d", len(entries))
	}
}

func TestAutosaveRecoveryIsNewerThanSavedFile(t *testing.T) {
	store := openTestStore(t)
	if _, err := store.Save(sampleProject("Saved")); err != nil {
		t.Fatal(err)
	}
	autosaved := strings.Replace(string(sampleProject("Recovered")), "2026-01-02T03:04:05Z", "2026-01-02T04:00:00Z", 1)
	if _, err := store.Autosave([]byte(autosaved)); err != nil {
		t.Fatal(err)
	}

	recoveries, err := store.Recoveries()
	if err != nil {
		t.Fatal(err)
	}
	if len(recoveries) != 1 {
		t.Fatalf("expected one recovery, got %d", len(recoveries))
	}
	if recoveries[0].Name != "Recovered" {
		t.Fatalf("recovery name = %q", recoveries[0].Name)
	}

	// Saving again clears the recovery copy: the saved file caught up.
	if _, err := store.Save([]byte(autosaved)); err != nil {
		t.Fatal(err)
	}
	recoveries, err = store.Recoveries()
	if err != nil {
		t.Fatal(err)
	}
	if len(recoveries) != 0 {
		t.Fatalf("stale autosave still offered after save: %+v", recoveries)
	}
}

func TestWriteExportSanitisesAndAvoidsOverwrite(t *testing.T) {
	store := openTestStore(t)
	first, err := store.WriteExport("../evil name.png", []byte("one"))
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(first) != "evil_name.png" {
		t.Fatalf("unsafe filename survived: %s", first)
	}
	second, err := store.WriteExport("evil name.png", []byte("two"))
	if err != nil {
		t.Fatal(err)
	}
	if first == second {
		t.Fatal("second export overwrote the first")
	}
	data, err := os.ReadFile(second)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "two" {
		t.Fatalf("export contents = %q", data)
	}
}

func TestSettingsRoundTripAndRejectInvalidJSON(t *testing.T) {
	store := openTestStore(t)
	if err := store.SetSetting("units", json.RawMessage(`{"display":"cm"}`)); err != nil {
		t.Fatal(err)
	}
	value, err := store.Setting("units")
	if err != nil {
		t.Fatal(err)
	}
	if string(value) != `{"display":"cm"}` {
		t.Fatalf("setting = %s", value)
	}
	if err := store.SetSetting("bad", json.RawMessage(`{`)); err == nil {
		t.Fatal("expected invalid JSON to be rejected")
	}
	if _, err := store.Setting("missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}
}
