// Package storage owns the project index (SQLite), project files, autosave,
// exports and settings. User data lives under %LOCALAPPDATA%\\Jervis, never in
// the source tree. Project files are versioned JSON; SQLite is the queryable
// index around them.
package storage

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"

	"github.com/jervis/jervis/core/internal/schema"
)

// ErrNotFound means a project or row does not exist.
var ErrNotFound = errors.New("storage: not found")

// ErrInvalidProject means the project envelope or its scene failed validation.
var ErrInvalidProject = errors.New("storage: invalid project")

// ProjectMeta is the row the project browser needs. Timestamps are Unix
// milliseconds so SQLite can sort and query them.
type ProjectMeta struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Path          string `json:"path"`
	CreatedAt     int64  `json:"createdAt"`
	UpdatedAt     int64  `json:"updatedAt"`
	ThumbnailPath string `json:"thumbnailPath,omitempty"`
}

// SavedProject is returned after a successful save.
type SavedProject struct {
	ProjectMeta
	SavedAt string `json:"savedAt"`
	Bytes   int    `json:"bytes"`
}

// OpenProject is returned by project.open.
type OpenProject struct {
	ID      string          `json:"id"`
	Name    string          `json:"name"`
	Path    string          `json:"path"`
	SavedAt string          `json:"savedAt"`
	Project json.RawMessage `json:"project"`
}

// Recovery describes an autosave newer than the saved project.
type Recovery struct {
	ProjectID  string          `json:"projectId"`
	Name       string          `json:"name"`
	SavedAt    string          `json:"savedAt"`
	SavedMtime time.Time       `json:"-"`
	Project    json.RawMessage `json:"project"`
}

// Store is safe for concurrent use by the IPC server.
type Store struct {
	root string
	db   *sql.DB
	mu   sync.Mutex
}

// Open creates the user-data layout and runs migrations.
func Open(root string) (*Store, error) {
	if root == "" {
		return nil, errors.New("storage: a data directory is required")
	}
	for _, dir := range []string{
		filepath.Join(root, "db"),
		filepath.Join(root, "projects"),
		filepath.Join(root, "exports"),
		filepath.Join(root, "logs"),
	} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, fmt.Errorf("storage: create %s: %w", dir, err)
		}
	}

	db, err := sql.Open("sqlite", filepath.Join(root, "db", "jervis.sqlite"))
	if err != nil {
		return nil, fmt.Errorf("storage: open database: %w", err)
	}
	db.SetMaxOpenConns(1)
	store := &Store{root: root, db: db}
	if err := store.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	if err := store.indexExistingProjects(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return store, nil
}

// Close flushes SQLite. Call it from the core's shutdown path.
func (s *Store) Close() error {
	if s.db == nil {
		return nil
	}
	return s.db.Close()
}

// Root is the user-data directory.
func (s *Store) Root() string { return s.root }

func (s *Store) migrate() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	statements := []string{
		`PRAGMA journal_mode = WAL`,
		`PRAGMA busy_timeout = 5000`,
		`CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at INTEGER NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS projects (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			path TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			thumbnail_path TEXT
		)`,
		`CREATE TABLE IF NOT EXISTS command_history (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			project_id TEXT,
			text TEXT NOT NULL,
			source TEXT NOT NULL,
			result TEXT NOT NULL,
			created_at INTEGER NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS command_history_project ON command_history(project_id, created_at)`,
		`CREATE TABLE IF NOT EXISTS ai_audit (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			at INTEGER NOT NULL,
			text TEXT NOT NULL,
			scene_summary TEXT NOT NULL,
			status TEXT NOT NULL,
			raw_output TEXT NOT NULL DEFAULT '',
			message TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE INDEX IF NOT EXISTS ai_audit_at ON ai_audit(at DESC)`,
		`CREATE TABLE IF NOT EXISTS settings (
			key TEXT PRIMARY KEY,
			value_json TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS assistant_prefs (
			key TEXT PRIMARY KEY,
			value_json TEXT NOT NULL,
			updated_at INTEGER NOT NULL
		)`,
	}
	for _, statement := range statements {
		if _, err := s.db.Exec(statement); err != nil {
			return fmt.Errorf("storage: migration failed: %w", err)
		}
	}
	if _, err := s.db.Exec(
		`INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(1, ?)`,
		time.Now().UnixMilli(),
	); err != nil {
		return fmt.Errorf("storage: record migration: %w", err)
	}
	return nil
}

// indexExistingProjects makes a project directory that predates the database
// (or survived a database reset) visible again.
func (s *Store) indexExistingProjects() error {
	entries, err := os.ReadDir(filepath.Join(s.root, "projects"))
	if err != nil {
		return fmt.Errorf("storage: scan projects: %w", err)
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		path := filepath.Join(s.root, "projects", entry.Name(), "project.jervis")
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		header, err := parseHeader(data)
		if err != nil {
			continue
		}
		info, err := os.Stat(path)
		if err != nil {
			continue
		}
		if _, err := s.db.Exec(
			`INSERT INTO projects(id, name, path, created_at, updated_at)
			 VALUES(?, ?, ?, ?, ?)
			 ON CONFLICT(id) DO UPDATE SET name=excluded.name, path=excluded.path, updated_at=excluded.updated_at`,
			header.ID, header.Name, path, info.ModTime().UnixMilli(), info.ModTime().UnixMilli(),
		); err != nil {
			return fmt.Errorf("storage: index project: %w", err)
		}
	}
	return nil
}

type projectHeader struct {
	SchemaVersion int    `json:"schemaVersion"`
	ID            string `json:"id"`
	Name          string `json:"name"`
	SavedAt       string `json:"savedAt"`
}

func parseHeader(data []byte) (projectHeader, error) {
	var header projectHeader
	if err := json.Unmarshal(data, &header); err != nil {
		return header, err
	}
	if header.ID == "" || header.Name == "" || header.SchemaVersion < 1 {
		return header, ErrInvalidProject
	}
	return header, nil
}

// storageBytes pretty-prints a validated project so files stay diffable. The
// IPC layer re-encodes params as compact JSON, so normalise here, at the write
// boundary, rather than trusting the caller's formatting.
func storageBytes(project []byte) ([]byte, error) {
	var buf bytes.Buffer
	if err := json.Indent(&buf, project, "", "  "); err != nil {
		return nil, err
	}
	if buf.Len() == 0 || buf.Bytes()[buf.Len()-1] != '\n' {
		buf.WriteByte('\n')
	}
	return buf.Bytes(), nil
}

// Save validates and atomically writes a project, keeping the previous file as
// project.jervis.bak. The project envelope and scene are validated first.
func (s *Store) Save(project json.RawMessage) (SavedProject, error) {
	if err := schema.ValidateProject(project); err != nil {
		return SavedProject{}, fmt.Errorf("%w: %v", ErrInvalidProject, err)
	}
	header, err := parseHeader(project)
	if err != nil {
		return SavedProject{}, err
	}
	if header.SchemaVersion > 1 {
		return SavedProject{}, fmt.Errorf("%w: newer project version %d", ErrInvalidProject, header.SchemaVersion)
	}
	id := safeID(header.ID)
	if id == "" || id != header.ID {
		return SavedProject{}, fmt.Errorf("%w: unsafe project id", ErrInvalidProject)
	}

	dir := filepath.Join(s.root, "projects", id)
	path := filepath.Join(dir, "project.jervis")
	stored, err := storageBytes(project)
	if err != nil {
		return SavedProject{}, fmt.Errorf("%w: %v", ErrInvalidProject, err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := atomicWrite(path, stored); err != nil {
		return SavedProject{}, err
	}
	// Clear an autosave once the real file has caught up.
	_ = os.Remove(filepath.Join(dir, "autosave", "autosave.jervis"))

	now := time.Now().UnixMilli()
	if _, err := s.db.Exec(
		`INSERT INTO projects(id, name, path, created_at, updated_at)
		 VALUES(?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET name=excluded.name, path=excluded.path, updated_at=excluded.updated_at`,
		id, header.Name, path, now, now,
	); err != nil {
		return SavedProject{}, fmt.Errorf("storage: record project: %w", err)
	}
	meta, err := s.projectMeta(id)
	if err != nil {
		return SavedProject{}, err
	}
	return SavedProject{ProjectMeta: meta, SavedAt: header.SavedAt, Bytes: len(stored)}, nil
}

// Autosave writes the crash-recovery copy without touching the saved file.
func (s *Store) Autosave(project json.RawMessage) (SavedProject, error) {
	if err := schema.ValidateProject(project); err != nil {
		return SavedProject{}, fmt.Errorf("%w: %v", ErrInvalidProject, err)
	}
	header, err := parseHeader(project)
	if err != nil {
		return SavedProject{}, err
	}
	id := safeID(header.ID)
	if id == "" || id != header.ID {
		return SavedProject{}, fmt.Errorf("%w: unsafe project id", ErrInvalidProject)
	}

	path := filepath.Join(s.root, "projects", id, "autosave", "autosave.jervis")
	stored, err := storageBytes(project)
	if err != nil {
		return SavedProject{}, fmt.Errorf("%w: %v", ErrInvalidProject, err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := atomicWrite(path, stored); err != nil {
		return SavedProject{}, err
	}
	meta, err := s.projectMeta(id)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return SavedProject{}, err
	}
	if errors.Is(err, ErrNotFound) {
		meta = ProjectMeta{ID: id, Name: header.Name, Path: path}
	}
	return SavedProject{ProjectMeta: meta, SavedAt: header.SavedAt, Bytes: len(stored)}, nil
}

// DiscardAutosave removes a recovery copy the user declined to restore.
func (s *Store) DiscardAutosave(id string) error {
	id = safeID(id)
	path := filepath.Join(s.root, "projects", id, "autosave", "autosave.jervis")
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("storage: discard autosave: %w", err)
	}
	return nil
}

// Open reads and validates a project file.
func (s *Store) Open(id string) (OpenProject, error) {
	id = safeID(id)
	path := filepath.Join(s.root, "projects", id, "project.jervis")
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return OpenProject{}, ErrNotFound
		}
		return OpenProject{}, fmt.Errorf("storage: read project: %w", err)
	}
	if err := schema.ValidateProject(data); err != nil {
		return OpenProject{}, fmt.Errorf("%w: %v", ErrInvalidProject, err)
	}
	header, err := parseHeader(data)
	if err != nil {
		return OpenProject{}, err
	}
	if header.SchemaVersion > 1 {
		return OpenProject{}, fmt.Errorf("%w: newer project version %d", ErrInvalidProject, header.SchemaVersion)
	}
	return OpenProject{
		ID:      header.ID,
		Name:    header.Name,
		Path:    path,
		SavedAt: header.SavedAt,
		Project: data,
	}, nil
}

// List returns projects newest first.
func (s *Store) List() ([]ProjectMeta, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(
		`SELECT id, name, path, created_at, updated_at, COALESCE(thumbnail_path, '')
		 FROM projects ORDER BY updated_at DESC`,
	)
	if err != nil {
		return nil, fmt.Errorf("storage: list projects: %w", err)
	}
	defer rows.Close()
	out := make([]ProjectMeta, 0, 8)
	for rows.Next() {
		var meta ProjectMeta
		if err := rows.Scan(&meta.ID, &meta.Name, &meta.Path, &meta.CreatedAt, &meta.UpdatedAt, &meta.ThumbnailPath); err != nil {
			return nil, err
		}
		out = append(out, meta)
	}
	return out, rows.Err()
}

// Delete removes a project directory and its index row.
func (s *Store) Delete(id string) error {
	id = safeID(id)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.RemoveAll(filepath.Join(s.root, "projects", id)); err != nil {
		return fmt.Errorf("storage: delete project: %w", err)
	}
	if _, err := s.db.Exec(`DELETE FROM projects WHERE id = ?`, id); err != nil {
		return fmt.Errorf("storage: delete project row: %w", err)
	}
	return nil
}

// Recoveries lists autosaves that are newer than their saved project. The
// caller offers these to the user instead of silently replacing work.
func (s *Store) Recoveries() ([]Recovery, error) {
	projectsDir := filepath.Join(s.root, "projects")
	entries, err := os.ReadDir(projectsDir)
	if err != nil {
		return nil, fmt.Errorf("storage: scan projects: %w", err)
	}
	out := make([]Recovery, 0)
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		id := entry.Name()
		autosavePath := filepath.Join(projectsDir, id, "autosave", "autosave.jervis")
		info, err := os.Stat(autosavePath)
		if err != nil {
			continue
		}
		savedInfo, err := os.Stat(filepath.Join(projectsDir, id, "project.jervis"))
		if err == nil && !info.ModTime().After(savedInfo.ModTime()) {
			continue
		}
		data, err := os.ReadFile(autosavePath)
		if err != nil {
			continue
		}
		header, err := parseHeader(data)
		if err != nil {
			continue
		}
		out = append(out, Recovery{
			ProjectID:  header.ID,
			Name:       header.Name,
			SavedAt:    header.SavedAt,
			SavedMtime: info.ModTime(),
			Project:    data,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SavedMtime.After(out[j].SavedMtime) })
	return out, nil
}

// WriteExport stores bytes under exports/ and returns an absolute path. The
// filename is sanitised and made unique; callers never choose a directory.
func (s *Store) WriteExport(filename string, data []byte) (string, error) {
	base := sanitiseFilename(filename)
	dir := filepath.Join(s.root, "exports")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("storage: create exports: %w", err)
	}
	path := filepath.Join(dir, base)
	for attempt := 2; ; attempt++ {
		if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
			break
		}
		ext := filepath.Ext(base)
		stem := strings.TrimSuffix(base, ext)
		path = filepath.Join(dir, fmt.Sprintf("%s-%d%s", stem, attempt, ext))
		if attempt > 1000 {
			return "", errors.New("storage: could not choose an export filename")
		}
	}
	if err := atomicWrite(path, data); err != nil {
		return "", err
	}
	return path, nil
}

// Setting reads a settings row as raw JSON.
func (s *Store) Setting(key string) (json.RawMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var value string
	err := s.db.QueryRow(`SELECT value_json FROM settings WHERE key = ?`, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return json.RawMessage(value), nil
}

// SetSetting writes a settings row. Values are JSON, never raw strings.
func (s *Store) SetSetting(key string, value json.RawMessage) error {
	if !json.Valid(value) {
		return errors.New("storage: setting value must be valid JSON")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(
		`INSERT INTO settings(key, value_json) VALUES(?, ?)
		 ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json`,
		key, string(value),
	)
	return err
}

// AIRecord is one local audit row of an online AI request. It records what was
// sent to the provider and the outcome, never an API key.
type AIRecord struct {
	ID           int64
	At           time.Time
	Text         string
	SceneSummary string
	Status       string
	RawOutput    string
	Message      string
}

// RecordAIExchange appends one local AI audit row. Callers must never pass
// credentials; text and scene summary are the only user data fields.
func (s *Store) RecordAIExchange(text, sceneSummary, status, rawOutput, message string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(
		`INSERT INTO ai_audit(at, text, scene_summary, status, raw_output, message)
		 VALUES(?, ?, ?, ?, ?, ?)`,
		time.Now().UnixMilli(), text, sceneSummary, status, rawOutput, message,
	)
	return err
}

// RecentAILog returns at most limit audit rows, newest first.
func (s *Store) RecentAILog(limit int) ([]AIRecord, error) {
	if limit <= 0 {
		limit = 20
	}
	if limit > 50 {
		limit = 50
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(
		`SELECT id, at, text, scene_summary, status, raw_output, message
		 FROM ai_audit ORDER BY id DESC LIMIT ?`,
		limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]AIRecord, 0, limit)
	for rows.Next() {
		var record AIRecord
		var atMillis int64
		if err := rows.Scan(
			&record.ID,
			&atMillis,
			&record.Text,
			&record.SceneSummary,
			&record.Status,
			&record.RawOutput,
			&record.Message,
		); err != nil {
			return nil, err
		}
		record.At = time.UnixMilli(atMillis).UTC()
		out = append(out, record)
	}
	return out, rows.Err()
}

// RecordCommand appends to the local command history. It never contains
// vertex arrays or secrets.
func (s *Store) RecordCommand(projectID, text, source, result string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(
		`INSERT INTO command_history(project_id, text, source, result, created_at) VALUES(?, ?, ?, ?, ?)`,
		projectID, text, source, result, time.Now().UnixMilli(),
	)
	return err
}

func (s *Store) projectMeta(id string) (ProjectMeta, error) {
	var meta ProjectMeta
	err := s.db.QueryRow(
		`SELECT id, name, path, created_at, updated_at, COALESCE(thumbnail_path, '') FROM projects WHERE id = ?`,
		id,
	).Scan(&meta.ID, &meta.Name, &meta.Path, &meta.CreatedAt, &meta.UpdatedAt, &meta.ThumbnailPath)
	if errors.Is(err, sql.ErrNoRows) {
		return meta, ErrNotFound
	}
	return meta, err
}

func atomicWrite(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("storage: create %s: %w", dir, err)
	}
	if existing, err := os.ReadFile(path); err == nil {
		if err := writeFile(filepath.Join(dir, filepath.Base(path)+".bak"), existing); err != nil {
			return err
		}
	}
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return fmt.Errorf("storage: create temp file: %w", err)
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("storage: write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("storage: sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("storage: close temp file: %w", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		// Windows can fail to replace a file that another process has open.
		// Retry briefly; the temp file is still there.
		for attempt := 0; attempt < 5; attempt++ {
			time.Sleep(20 * time.Millisecond)
			if err = os.Rename(tmpPath, path); err == nil {
				return nil
			}
		}
		return fmt.Errorf("storage: replace %s: %w", path, err)
	}
	return nil
}

func writeFile(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpPath, path)
}

var unsafeID = regexp.MustCompile(`[^A-Za-z0-9_-]`)

func safeID(id string) string {
	cleaned := unsafeID.ReplaceAllString(id, "-")
	cleaned = strings.Trim(cleaned, "-")
	if len(cleaned) > 80 {
		cleaned = cleaned[:80]
	}
	return cleaned
}

var unsafeFilename = regexp.MustCompile(`[^A-Za-z0-9._-]`)

func sanitiseFilename(name string) string {
	name = filepath.Base(strings.TrimSpace(name))
	name = unsafeFilename.ReplaceAllString(name, "_")
	name = strings.Trim(name, "._")
	if name == "" {
		name = "export"
	}
	if len(name) > 120 {
		ext := filepath.Ext(name)
		name = name[:120-len(ext)] + ext
	}
	return name
}

// Copy is a small helper used by tests and by the autosave migration path.
func Copy(dst string, src io.Reader) error {
	file, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer file.Close()
	_, err = io.Copy(file, src)
	return err
}
