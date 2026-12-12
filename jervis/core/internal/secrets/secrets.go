// Package secrets will wrap Windows Credential Manager for API keys (phase 8).
// Keys are never written to files, the database or logs.
package secrets

import "errors"

// ErrUnavailable means the platform credential store could not be reached.
var ErrUnavailable = errors.New("secrets: unavailable")
