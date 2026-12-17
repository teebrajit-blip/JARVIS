// Package settings owns persisted user settings and assistant preferences.
// The value is validated as one versioned object and stored in the SQLite
// settings table as JSON so it migrates like project files and the database.
package settings

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"

	"github.com/jervis/jervis/core/internal/schema"
	"github.com/jervis/jervis/core/internal/storage"
)

// ErrUnknownKey means the setting is not part of the schema.
var ErrUnknownKey = errors.New("settings: unknown key")

// ErrInvalidValue means a setting value failed validation.
var ErrInvalidValue = errors.New("settings: invalid value")

// storageKey is the single row that holds the complete typed settings object.
// The table itself is generic; storing the object under one versioned key
// keeps migrations atomic and avoids half-applied cross-field updates.
const storageKey = "voice.settings"

// Store is the small slice of storage.Store the settings service needs.
type Store interface {
	Setting(key string) (json.RawMessage, error)
	SetSetting(key string, value json.RawMessage) error
}

// Listener is called after a successful update with the new settings. It must
// not call back into the service synchronously.
type Listener func(schema.VoiceSettings)

// Service holds the current validated settings and persists updates.
type Service struct {
	mu        sync.RWMutex
	store     Store
	value     schema.VoiceSettings
	listeners map[int]Listener
	nextSub   int
}

// Defaults are the offline-first defaults for phase 7. Online AI stays off
// until the user opts in; debug transcript logging stays off for privacy.
func Defaults() schema.VoiceSettings {
	return schema.VoiceSettings{
		VoiceEnabled:        true,
		WakeWordEnabled:     true,
		WakePhrase:          "Hey Jervis",
		TTSEnabled:          true,
		TTSVoice:            "",
		DebugLogTranscripts: false,
		Hotkey:              "Ctrl+Alt+J",
		Autostart:           true,
		OnlineAI:            false,
	}
}

// New loads settings from storage, falling back to defaults when no row has
// been written yet. A corrupt or invalid stored object returns an error rather
// than silently discarding a user's preference.
func New(store Store) (*Service, error) {
	s := &Service{store: store, value: Defaults(), listeners: map[int]Listener{}}
	if store == nil {
		return s, nil
	}
	raw, err := store.Setting(storageKey)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return s, nil
		}
		return nil, fmt.Errorf("settings: read: %w", err)
	}
	var loaded schema.VoiceSettings
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return nil, fmt.Errorf("%w: stored settings are not valid JSON: %v", ErrInvalidValue, err)
	}
	// Missing new fields on an older row pick up defaults before validation.
	loaded = mergeMissing(loaded, raw)
	if err := Validate(loaded); err != nil {
		return nil, err
	}
	s.value = loaded
	return s, nil
}

// mergeMissing fills fields absent from an older persisted object from the
// defaults so a schema addition does not reset the whole settings row.
func mergeMissing(loaded schema.VoiceSettings, raw json.RawMessage) schema.VoiceSettings {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return loaded
	}
	defaults := Defaults()
	if _, ok := fields["voiceEnabled"]; !ok {
		loaded.VoiceEnabled = defaults.VoiceEnabled
	}
	if _, ok := fields["wakeWordEnabled"]; !ok {
		loaded.WakeWordEnabled = defaults.WakeWordEnabled
	}
	if _, ok := fields["wakePhrase"]; !ok {
		loaded.WakePhrase = defaults.WakePhrase
	}
	if _, ok := fields["ttsEnabled"]; !ok {
		loaded.TTSEnabled = defaults.TTSEnabled
	}
	if _, ok := fields["ttsVoice"]; !ok {
		loaded.TTSVoice = defaults.TTSVoice
	}
	if _, ok := fields["debugLogTranscripts"]; !ok {
		loaded.DebugLogTranscripts = defaults.DebugLogTranscripts
	}
	if _, ok := fields["hotkey"]; !ok {
		loaded.Hotkey = defaults.Hotkey
	}
	if _, ok := fields["autostart"]; !ok {
		loaded.Autostart = defaults.Autostart
	}
	if _, ok := fields["onlineAI"]; !ok {
		loaded.OnlineAI = defaults.OnlineAI
	}
	return loaded
}

var hotkeyPattern = regexp.MustCompile(`^[A-Za-z0-9]+(?:\+[A-Za-z0-9]+){1,4}$`)

// Validate checks every field and cross-field rule.
func Validate(value schema.VoiceSettings) error {
	phrase := strings.TrimSpace(value.WakePhrase)
	if phrase == "" {
		return fmt.Errorf("%w: wakePhrase must not be empty", ErrInvalidValue)
	}
	if len([]rune(phrase)) > 64 {
		return fmt.Errorf("%w: wakePhrase is too long", ErrInvalidValue)
	}
	if strings.ContainsAny(phrase, "\r\n\t") {
		return fmt.Errorf("%w: wakePhrase must be a single line", ErrInvalidValue)
	}
	if len([]rune(value.TTSVoice)) > 128 || strings.ContainsAny(value.TTSVoice, "\r\n\x00") {
		return fmt.Errorf("%w: ttsVoice is invalid", ErrInvalidValue)
	}
	hotkey := strings.TrimSpace(value.Hotkey)
	if hotkey == "" || !hotkeyPattern.MatchString(hotkey) {
		return fmt.Errorf("%w: hotkey must look like Ctrl+Alt+J", ErrInvalidValue)
	}
	return nil
}

// Get returns a copy of the current settings.
func (s *Service) Get() schema.VoiceSettings {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.value
}

// Value returns one field by its JSON field name.
func (s *Service) Value(key string) (any, error) {
	value := s.Get()
	switch key {
	case "voiceEnabled":
		return value.VoiceEnabled, nil
	case "wakeWordEnabled":
		return value.WakeWordEnabled, nil
	case "wakePhrase":
		return value.WakePhrase, nil
	case "ttsEnabled":
		return value.TTSEnabled, nil
	case "ttsVoice":
		return value.TTSVoice, nil
	case "debugLogTranscripts":
		return value.DebugLogTranscripts, nil
	case "hotkey":
		return value.Hotkey, nil
	case "autostart":
		return value.Autostart, nil
	case "onlineAI":
		return value.OnlineAI, nil
	default:
		return nil, ErrUnknownKey
	}
}

// Set validates and persists a complete settings object.
func (s *Service) Set(next schema.VoiceSettings) (schema.VoiceSettings, error) {
	next.WakePhrase = strings.TrimSpace(next.WakePhrase)
	next.Hotkey = strings.TrimSpace(next.Hotkey)
	if err := Validate(next); err != nil {
		return s.Get(), err
	}
	data, err := json.Marshal(next)
	if err != nil {
		return s.Get(), fmt.Errorf("settings: encode: %w", err)
	}

	s.mu.Lock()
	if s.store != nil {
		if err := s.store.SetSetting(storageKey, data); err != nil {
			s.mu.Unlock()
			return s.Get(), fmt.Errorf("settings: write: %w", err)
		}
	}
	s.value = next
	listeners := make([]Listener, 0, len(s.listeners))
	for _, listener := range s.listeners {
		listeners = append(listeners, listener)
	}
	s.mu.Unlock()

	for _, listener := range listeners {
		listener(next)
	}
	return next, nil
}

// Update applies raw JSON values by field name to the current settings. Every
// supplied field is type-checked and the merged object is validated before it
// is written, so a partial update can never leave half a change behind.
func (s *Service) Update(patch map[string]json.RawMessage) (schema.VoiceSettings, error) {
	if len(patch) == 0 {
		return s.Get(), fmt.Errorf("%w: no settings supplied", ErrInvalidValue)
	}
	next := s.Get()
	for key, raw := range patch {
		if len(raw) == 0 {
			return next, fmt.Errorf("%w: %s has no value", ErrInvalidValue, key)
		}
		switch key {
		case "voiceEnabled":
			if err := json.Unmarshal(raw, &next.VoiceEnabled); err != nil {
				return next, fmt.Errorf("%w: %s must be a boolean", ErrInvalidValue, key)
			}
		case "wakeWordEnabled":
			if err := json.Unmarshal(raw, &next.WakeWordEnabled); err != nil {
				return next, fmt.Errorf("%w: %s must be a boolean", ErrInvalidValue, key)
			}
		case "wakePhrase":
			if err := json.Unmarshal(raw, &next.WakePhrase); err != nil {
				return next, fmt.Errorf("%w: %s must be a string", ErrInvalidValue, key)
			}
		case "ttsEnabled":
			if err := json.Unmarshal(raw, &next.TTSEnabled); err != nil {
				return next, fmt.Errorf("%w: %s must be a boolean", ErrInvalidValue, key)
			}
		case "ttsVoice":
			if err := json.Unmarshal(raw, &next.TTSVoice); err != nil {
				return next, fmt.Errorf("%w: %s must be a string", ErrInvalidValue, key)
			}
		case "debugLogTranscripts":
			if err := json.Unmarshal(raw, &next.DebugLogTranscripts); err != nil {
				return next, fmt.Errorf("%w: %s must be a boolean", ErrInvalidValue, key)
			}
		case "hotkey":
			if err := json.Unmarshal(raw, &next.Hotkey); err != nil {
				return next, fmt.Errorf("%w: %s must be a string", ErrInvalidValue, key)
			}
		case "autostart":
			if err := json.Unmarshal(raw, &next.Autostart); err != nil {
				return next, fmt.Errorf("%w: %s must be a boolean", ErrInvalidValue, key)
			}
		case "onlineAI":
			if err := json.Unmarshal(raw, &next.OnlineAI); err != nil {
				return next, fmt.Errorf("%w: %s must be a boolean", ErrInvalidValue, key)
			}
		default:
			return next, fmt.Errorf("%w: %s", ErrUnknownKey, key)
		}
	}
	return s.Set(next)
}

// Subscribe registers a listener for successful changes and returns an
// unsubscribe function.
func (s *Service) Subscribe(listener Listener) func() {
	if listener == nil {
		return func() {}
	}
	s.mu.Lock()
	if s.listeners == nil {
		s.listeners = map[int]Listener{}
	}
	s.nextSub++
	id := s.nextSub
	s.listeners[id] = listener
	s.mu.Unlock()
	return func() {
		s.mu.Lock()
		delete(s.listeners, id)
		s.mu.Unlock()
	}
}
