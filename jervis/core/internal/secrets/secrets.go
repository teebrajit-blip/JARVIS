// Package secrets wraps Windows Credential Manager for API keys.
// Keys are never written to files, the database or logs.
package secrets

import (
	"errors"
	"sync"
)

// ErrUnavailable means the platform credential store could not be reached.
var ErrUnavailable = errors.New("secrets: unavailable")

// ErrNotFound means no credential exists for the requested target.
var ErrNotFound = errors.New("secrets: not found")

// DefaultTarget is the Credential Manager target for the Gemini API key.
const DefaultTarget = "JERVIS:gemini"

// Store abstracts the platform credential store so callers and tests can
// replace it without touching Windows APIs.
type Store interface {
	Get(target string) (string, error)
	Set(target, secret string) error
	Delete(target string) error
}

// MemoryStore is an in-memory Store for tests. It never touches disk.
type MemoryStore struct {
	mu     sync.Mutex
	values map[string]string
}

// NewMemoryStore returns an empty in-memory credential store.
func NewMemoryStore() *MemoryStore {
	return &MemoryStore{values: map[string]string{}}
}

// Get returns the stored secret.
func (m *MemoryStore) Get(target string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	value, ok := m.values[target]
	if !ok {
		return "", ErrNotFound
	}
	return value, nil
}

// Set stores a secret in memory.
func (m *MemoryStore) Set(target, secret string) error {
	if target == "" {
		return errors.New("secrets: target must not be empty")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.values == nil {
		m.values = map[string]string{}
	}
	m.values[target] = secret
	return nil
}

// Delete removes a secret from memory.
func (m *MemoryStore) Delete(target string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.values, target)
	return nil
}
