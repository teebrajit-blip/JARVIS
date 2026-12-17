package settings

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/jervis/jervis/core/internal/schema"
	"github.com/jervis/jervis/core/internal/storage"
)

func TestDefaultsAreOfflineFirst(t *testing.T) {
	service, err := New(nil)
	if err != nil {
		t.Fatal(err)
	}
	s := service.Get()
	if !s.VoiceEnabled || !s.WakeWordEnabled || !s.TTSEnabled {
		t.Fatalf("expected voice, wake word and TTS enabled by default: %+v", s)
	}
	if s.WakePhrase != "Hey Jervis" || s.Hotkey != "Ctrl+Alt+J" {
		t.Fatalf("unexpected defaults: %+v", s)
	}
	if s.OnlineAI || s.DebugLogTranscripts {
		t.Fatalf("online AI and transcript debug logging must default off: %+v", s)
	}
}

func TestSetPersistsAndReloads(t *testing.T) {
	store := newFakeStore()
	service, err := New(store)
	if err != nil {
		t.Fatal(err)
	}

	next := service.Get()
	next.TTSEnabled = false
	next.TTSVoice = "Microsoft Zira Desktop"
	next.WakePhrase = "Hey Jarvis"
	updated, err := service.Set(next)
	if err != nil {
		t.Fatal(err)
	}
	if updated.WakePhrase != "Hey Jarvis" {
		t.Fatalf("updated = %+v", updated)
	}

	reloaded, err := New(store)
	if err != nil {
		t.Fatal(err)
	}
	if got := reloaded.Get(); got != updated {
		t.Fatalf("reloaded = %+v, want %+v", got, updated)
	}
}

func TestUpdateValidatesPartialChangesAtomically(t *testing.T) {
	store := newFakeStore()
	service, err := New(store)
	if err != nil {
		t.Fatal(err)
	}
	before := service.Get()

	next, err := service.Update(map[string]json.RawMessage{
		"ttsEnabled":          json.RawMessage(`false`),
		"debugLogTranscripts": json.RawMessage(`true`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if next.TTSEnabled || !next.DebugLogTranscripts {
		t.Fatalf("updated = %+v", next)
	}

	// One bad field must leave every field untouched.
	if _, err := service.Update(map[string]json.RawMessage{
		"hotkey":       json.RawMessage(`"not a hotkey"`),
		"ttsEnabled":   json.RawMessage(`true`),
		"wakePhrase":   json.RawMessage(`"   "`),
		"onlineAI":     json.RawMessage(`"yes"`),
		"unknownField": json.RawMessage(`true`),
	}); err == nil {
		t.Fatal("expected update to be rejected")
	}
	if got := service.Get(); got.TTSEnabled != next.TTSEnabled || got.WakePhrase != next.WakePhrase || got.Hotkey != next.Hotkey {
		t.Fatalf("failed update changed settings: %+v", got)
	}
	if before.WakePhrase != service.Get().WakePhrase {
		t.Fatal("unexpected baseline drift")
	}
}

func TestRejectInvalidStoredSettings(t *testing.T) {
	store := newFakeStore()
	if err := store.SetSetting(storageKey, json.RawMessage(`{"voiceEnabled":true,"wakePhrase":""}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := New(store); !errors.Is(err, ErrInvalidValue) {
		t.Fatalf("expected ErrInvalidValue, got %v", err)
	}
}

func TestValueAndSubscribe(t *testing.T) {
	service, err := New(newFakeStore())
	if err != nil {
		t.Fatal(err)
	}
	if v, err := service.Value("wakePhrase"); err != nil || v != "Hey Jervis" {
		t.Fatalf("Value = %v, %v", v, err)
	}
	if _, err := service.Value("nope"); !errors.Is(err, ErrUnknownKey) {
		t.Fatalf("expected ErrUnknownKey, got %v", err)
	}

	seen := 0
	unsubscribe := service.Subscribe(func(schema.VoiceSettings) { seen++ })
	next := service.Get()
	next.OnlineAI = true
	if _, err := service.Set(next); err != nil {
		t.Fatal(err)
	}
	unsubscribe()
	next.OnlineAI = false
	if _, err := service.Set(next); err != nil {
		t.Fatal(err)
	}
	if seen != 1 {
		t.Fatalf("listener called %d times, want 1", seen)
	}
}

type fakeStore struct {
	values map[string]json.RawMessage
}

func newFakeStore() *fakeStore {
	return &fakeStore{values: map[string]json.RawMessage{}}
}

func (f *fakeStore) Setting(key string) (json.RawMessage, error) {
	value, ok := f.values[key]
	if !ok {
		return nil, storage.ErrNotFound
	}
	return value, nil
}

func (f *fakeStore) SetSetting(key string, value json.RawMessage) error {
	if !json.Valid(value) {
		return errors.New("invalid json")
	}
	f.values[key] = append(json.RawMessage(nil), value...)
	return nil
}
