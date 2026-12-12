// Package logging writes structured JSON lines. Logs never contain secrets;
// callers are responsible for not passing tokens or keys as values.
package logging

import (
	"encoding/json"
	"io"
	"os"
	"sync"
	"time"
)

// Level is the severity of a log line.
type Level string

const (
	// LevelDebug is for local diagnosis only.
	LevelDebug Level = "debug"
	// LevelInfo is the normal operational level.
	LevelInfo Level = "info"
	// LevelWarn signals a recoverable problem.
	LevelWarn Level = "warn"
	// LevelError signals a failure the user should see.
	LevelError Level = "error"
)

// Logger writes one JSON object per line. It is safe for concurrent use.
type Logger struct {
	mu     sync.Mutex
	w      io.Writer
	module string
}

// New creates a logger writing to w, tagged with module.
func New(w io.Writer, module string) *Logger {
	return &Logger{w: w, module: module}
}

// Discard drops everything. Useful in tests.
func Discard() *Logger {
	return New(io.Discard, "discard")
}

// Stderr is a convenience logger for development.
func Stderr(module string) *Logger {
	return New(os.Stderr, module)
}

// Debug logs at debug level.
func (l *Logger) Debug(msg string, kv ...any) { l.log(LevelDebug, msg, kv...) }

// Info logs at info level.
func (l *Logger) Info(msg string, kv ...any) { l.log(LevelInfo, msg, kv...) }

// Warn logs at warn level.
func (l *Logger) Warn(msg string, kv ...any) { l.log(LevelWarn, msg, kv...) }

// Error logs at error level.
func (l *Logger) Error(msg string, kv ...any) { l.log(LevelError, msg, kv...) }

func (l *Logger) log(level Level, msg string, kv ...any) {
	entry := make(map[string]any, 4+len(kv)/2)
	entry["time"] = time.Now().UTC().Format(time.RFC3339Nano)
	entry["level"] = string(level)
	entry["module"] = l.module
	entry["msg"] = msg
	for i := 0; i+1 < len(kv); i += 2 {
		key, ok := kv[i].(string)
		if !ok {
			continue
		}
		entry[key] = normalize(kv[i+1])
	}

	data, err := json.Marshal(entry)
	if err != nil {
		return
	}
	data = append(data, '\n')

	l.mu.Lock()
	defer l.mu.Unlock()
	_, _ = l.w.Write(data)
}

func normalize(v any) any {
	if err, ok := v.(error); ok {
		return err.Error()
	}
	return v
}
