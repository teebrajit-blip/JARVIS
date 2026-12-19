package logging

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultMaxBytes rotates a daily log file before it grows past ~5 MB.
	DefaultMaxBytes int64 = 5 << 20
	// DefaultMaxAge removes log files older than two weeks.
	DefaultMaxAge = 14 * 24 * time.Hour
	// DefaultMaxFiles bounds the retained log set.
	DefaultMaxFiles = 30
)

// FileConfig controls the rotating JSONL log writer.
type FileConfig struct {
	Dir      string
	Prefix   string
	MaxBytes int64
	MaxAge   time.Duration
	MaxFiles int
	// Now is optional; tests inject a deterministic clock.
	Now func() time.Time
}

// RotatingFile appends JSONL records to <prefix>-YYYY-MM-DD[.N].jsonl,
// rotates on UTC date or size, and prunes old files. It is safe for concurrent
// use and never follows a path outside Dir.
type RotatingFile struct {
	mu     sync.Mutex
	cfg    FileConfig
	now    func() time.Time
	file   *os.File
	path   string
	day    string
	seq    int
	size   int64
	closed bool
}

var errFileClosed = errors.New("logging: file writer is closed")

// OpenRotatingFile creates the log directory, opens today's file and prunes
// files outside the retention policy.
func OpenRotatingFile(cfg FileConfig) (*RotatingFile, error) {
	cfg.Dir = strings.TrimSpace(cfg.Dir)
	if cfg.Dir == "" {
		return nil, errors.New("logging: log directory is empty")
	}
	if cfg.Prefix == "" {
		cfg.Prefix = "core"
	}
	if strings.ContainsAny(cfg.Prefix, `/\`) || cfg.Prefix == "." || cfg.Prefix == ".." {
		return nil, fmt.Errorf("logging: invalid log prefix %q", cfg.Prefix)
	}
	if cfg.MaxBytes <= 0 {
		cfg.MaxBytes = DefaultMaxBytes
	}
	if cfg.MaxAge <= 0 {
		cfg.MaxAge = DefaultMaxAge
	}
	if cfg.MaxFiles <= 0 {
		cfg.MaxFiles = DefaultMaxFiles
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if err := os.MkdirAll(cfg.Dir, 0o755); err != nil {
		return nil, err
	}
	w := &RotatingFile{cfg: cfg, now: cfg.Now}
	day := w.now().UTC().Format("2006-01-02")
	path, seq, size, err := w.chooseFile(day, 0)
	if err != nil {
		return nil, err
	}
	if err := w.open(path, day, seq, size); err != nil {
		return nil, err
	}
	w.prune()
	return w, nil
}

func (w *RotatingFile) fileName(day string, seq int) string {
	if seq == 0 {
		return fmt.Sprintf("%s-%s.jsonl", w.cfg.Prefix, day)
	}
	return fmt.Sprintf("%s-%s.%d.jsonl", w.cfg.Prefix, day, seq)
}

func (w *RotatingFile) chooseFile(day string, startSeq int) (string, int, int64, error) {
	for seq := startSeq; seq < startSeq+10_000; seq++ {
		path := filepath.Join(w.cfg.Dir, w.fileName(day, seq))
		info, err := os.Stat(path)
		if errors.Is(err, os.ErrNotExist) {
			return path, seq, 0, nil
		}
		if err != nil {
			return "", 0, 0, err
		}
		if info.IsDir() {
			continue
		}
		if info.Size() < w.cfg.MaxBytes {
			return path, seq, info.Size(), nil
		}
	}
	return "", 0, 0, errors.New("logging: could not find a free log file name")
}

func (w *RotatingFile) open(path string, day string, seq int, size int64) error {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	w.file = file
	w.path = path
	w.day = day
	w.seq = seq
	w.size = size
	return nil
}

// Write rotates if the UTC date changed or the record would exceed MaxBytes.
func (w *RotatingFile) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return 0, errFileClosed
	}
	day := w.now().UTC().Format("2006-01-02")
	needsRotate := w.file == nil || day != w.day
	if !needsRotate && w.size > 0 && w.size+int64(len(p)) > w.cfg.MaxBytes {
		needsRotate = true
	}
	if needsRotate {
		startSeq := 0
		if day == w.day && w.file != nil && w.size > 0 {
			startSeq = w.seq + 1
		}
		path, seq, size, err := w.chooseFile(day, startSeq)
		if err != nil {
			return 0, err
		}
		if w.file != nil {
			_ = w.file.Close()
			w.file = nil
		}
		if err := w.open(path, day, seq, size); err != nil {
			return 0, err
		}
		w.pruneLocked()
	}
	n, err := w.file.Write(p)
	w.size += int64(n)
	return n, err
}

// Close closes the current file. Further writes fail.
func (w *RotatingFile) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return nil
	}
	w.closed = true
	if w.file == nil {
		return nil
	}
	err := w.file.Close()
	w.file = nil
	return err
}

func (w *RotatingFile) prune() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.pruneLocked()
}

type logFileInfo struct {
	path    string
	modTime time.Time
}

func (w *RotatingFile) pruneLocked() {
	entries, err := os.ReadDir(w.cfg.Dir)
	if err != nil {
		return
	}
	prefix := w.cfg.Prefix + "-"
	files := make([]logFileInfo, 0, len(entries))
	cutoff := w.now().Add(-w.cfg.MaxAge)
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasPrefix(name, prefix) || !strings.HasSuffix(name, ".jsonl") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		path := filepath.Join(w.cfg.Dir, name)
		if path == w.path {
			files = append(files, logFileInfo{path: path, modTime: info.ModTime()})
			continue
		}
		if info.ModTime().Before(cutoff) {
			_ = os.Remove(path)
			continue
		}
		files = append(files, logFileInfo{path: path, modTime: info.ModTime()})
	}
	if len(files) <= w.cfg.MaxFiles {
		return
	}
	sort.Slice(files, func(i, j int) bool {
		if files[i].modTime.Equal(files[j].modTime) {
			return files[i].path > files[j].path
		}
		return files[i].modTime.After(files[j].modTime)
	})
	for _, file := range files[w.cfg.MaxFiles:] {
		if file.path == w.path {
			continue
		}
		_ = os.Remove(file.path)
	}
}
