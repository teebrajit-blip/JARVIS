package logging

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestLoggerWritesStructuredJSONLines(t *testing.T) {
	var buf bytes.Buffer
	logger := New(&buf, "voice")
	logger.Debug("listening", "partial", true)
	logger.Info("armed", "sampleRate", 16000)
	logger.Warn("degraded", "reason", "no model")
	logger.Error("failed", "err", errors.New("device offline"))

	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 4 {
		t.Fatalf("expected 4 lines, got %d", len(lines))
	}
	wantLevels := []string{"debug", "info", "warn", "error"}
	for i, line := range lines {
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("line %d is not valid JSON: %v", i, err)
		}
		if entry["module"] != "voice" {
			t.Fatalf("line %d module = %v", i, entry["module"])
		}
		if entry["level"] != wantLevels[i] {
			t.Fatalf("line %d level = %v, want %s", i, entry["level"], wantLevels[i])
		}
		if entry["time"] == "" || entry["msg"] == "" {
			t.Fatalf("line %d missing time/msg: %v", i, entry)
		}
	}
	if !strings.Contains(lines[3], "device offline") {
		t.Fatalf("error value was not normalized: %s", lines[3])
	}
}

func TestLoggerIgnoresOddKeyValuePairs(t *testing.T) {
	var buf bytes.Buffer
	logger := New(&buf, "core")
	logger.Info("odd", "missingValue")
	logger.Info("also-odd", 42, "ignored")
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 lines, got %d", len(lines))
	}
	for _, line := range lines {
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("invalid JSON: %v", err)
		}
		if _, ok := entry["42"]; ok {
			t.Fatalf("non-string key was accepted: %v", entry)
		}
	}
}

func TestRotatingFileRotatesBySizeAndRetainsNewest(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)
	writer, err := OpenRotatingFile(FileConfig{
		Dir:      dir,
		Prefix:   "core",
		MaxBytes: 40,
		MaxAge:   24 * time.Hour,
		MaxFiles: 2,
		Now:      func() time.Time { return now },
	})
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	for i := 0; i < 6; i++ {
		if _, err := writer.Write([]byte("0123456789\n")); err != nil {
			t.Fatalf("write %d: %v", i, err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read dir: %v", err)
	}
	if len(entries) == 0 || len(entries) > 2 {
		t.Fatalf("expected at most 2 retained files, got %d", len(entries))
	}
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil {
			t.Fatalf("stat: %v", err)
		}
		if info.Size() > 40 {
			t.Fatalf("%s grew past MaxBytes: %d", entry.Name(), info.Size())
		}
	}
}

func TestRotatingFileRotatesAndPrunesByDate(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 18, 23, 59, 0, 0, time.UTC)
	writer, err := OpenRotatingFile(FileConfig{
		Dir:      dir,
		Prefix:   "core",
		MaxBytes: 1 << 20,
		MaxAge:   48 * time.Hour,
		MaxFiles: 10,
		Now:      func() time.Time { return now },
	})
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if _, err := writer.Write([]byte("{\"day\":1}\n")); err != nil {
		t.Fatalf("write day 1: %v", err)
	}
	first := writer.path
	now = now.Add(24 * time.Hour)
	if _, err := writer.Write([]byte("{\"day\":2}\n")); err != nil {
		t.Fatalf("write day 2: %v", err)
	}
	second := writer.path
	if first == second {
		t.Fatalf("date change did not rotate: %s", first)
	}
	if !strings.Contains(filepath.Base(first), "2026-12-18") || !strings.Contains(filepath.Base(second), "2026-12-19") {
		t.Fatalf("unexpected daily file names: %s, %s", first, second)
	}

	// Age the first file beyond MaxAge and keep the second recent; the next
	// rotation must prune only the expired file.
	old := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	if err := os.Chtimes(first, old, old); err != nil {
		t.Fatalf("chtimes old: %v", err)
	}
	recent := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	if err := os.Chtimes(second, recent, recent); err != nil {
		t.Fatalf("chtimes recent: %v", err)
	}
	now = now.Add(24 * time.Hour)
	if _, err := writer.Write([]byte("{\"day\":3}\n")); err != nil {
		t.Fatalf("write day 3: %v", err)
	}
	if _, err := os.Stat(first); !os.IsNotExist(err) {
		t.Fatalf("expired log file was kept: %v", err)
	}
	if _, err := os.Stat(second); err != nil {
		t.Fatalf("recent log file was removed: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	if _, err := writer.Write([]byte("after close\n")); err == nil {
		t.Fatal("write after close succeeded")
	}
}

func TestRotatingFileRejectsInvalidConfig(t *testing.T) {
	if _, err := OpenRotatingFile(FileConfig{Dir: "  "}); err == nil {
		t.Fatal("empty dir accepted")
	}
	if _, err := OpenRotatingFile(FileConfig{Dir: t.TempDir(), Prefix: "../escape"}); err == nil {
		t.Fatal("path-like prefix accepted")
	}
}

func TestRotatingFileConcurrentWritesStayWholeLines(t *testing.T) {
	dir := t.TempDir()
	writer, err := OpenRotatingFile(FileConfig{
		Dir:      dir,
		Prefix:   "core",
		MaxBytes: 1024,
		MaxFiles: 500,
	})
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	logger := New(writer, "core")
	var wg sync.WaitGroup
	for worker := 0; worker < 8; worker++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 40; i++ {
				logger.Info("concurrent", "worker", id, "i", i)
			}
		}(worker)
	}
	wg.Wait()
	if err := writer.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read dir: %v", err)
	}
	total := 0
	for _, entry := range entries {
		data, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err != nil {
			t.Fatalf("read: %v", err)
		}
		for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
			if line == "" {
				continue
			}
			var parsed map[string]any
			if err := json.Unmarshal([]byte(line), &parsed); err != nil {
				t.Fatalf("torn line in %s: %q", entry.Name(), line)
			}
			total++
		}
	}
	if total != 8*40 {
		t.Fatalf("expected %d log lines, got %d", 8*40, total)
	}
}
