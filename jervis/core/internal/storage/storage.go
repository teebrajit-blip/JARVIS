// Package storage will own SQLite (project index, command history, settings)
// and project file IO (phase 5). User data lives under
// %LOCALAPPDATA%\Jervis, never in the source tree.
package storage

import "errors"

// ErrNotFound means a project or row does not exist.
var ErrNotFound = errors.New("storage: not found")
