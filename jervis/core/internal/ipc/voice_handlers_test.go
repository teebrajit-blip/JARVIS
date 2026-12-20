package ipc

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/jervis/jervis/core/internal/logging"
	"github.com/jervis/jervis/core/internal/schema"
	"github.com/jervis/jervis/core/internal/settings"
	"github.com/jervis/jervis/core/internal/storage"
	"github.com/jervis/jervis/core/internal/voice"
)

type silentSpeaker struct{}

func (silentSpeaker) Available() bool { return true }
func (silentSpeaker) Name() string    { return "silent" }
func (silentSpeaker) Speak(ctx context.Context, text string) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(100 * time.Millisecond):
		return nil
	}
}
func (silentSpeaker) Stop() error { return nil }

func newVoiceServer(t *testing.T) string {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	settingsService, err := settings.New(store)
	if err != nil {
		t.Fatalf("settings.New: %v", err)
	}
	voiceService := voice.New(voice.Config{
		Settings: settingsService,
		Fixture: &voice.FixtureScript{
			Utterances: []string{
				"hey jervis create a mobius band",
				"hey jervis save this creation",
			},
			Interval: 300 * time.Millisecond,
		},
		Deps: voice.Deps{
			NewSpeaker: func(string) voice.Speaker { return silentSpeaker{} },
		},
	})
	t.Cleanup(voiceService.Close)

	srv, err := New(Config{
		Token:        testToken,
		Origins:      []string{testOrigin},
		Version:      "test",
		Logger:       logging.Discard(),
		PingInterval: time.Minute,
		Storage:      store,
		Settings:     settingsService,
		Voice:        voiceService,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	t.Cleanup(srv.Close)
	ts := newHTTPTestServer(t, srv)
	return ts
}

func readEvent(t *testing.T, conn *websocket.Conn, ctx context.Context, name string) map[string]any {
	t.Helper()
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		var event schema.ServerEvent
		if err := json.Unmarshal(data, &event); err != nil {
			t.Fatalf("decode event: %v", err)
		}
		if event.Event != name {
			continue
		}
		payload, _ := event.Data.(map[string]any)
		return payload
	}
}

func TestSettingsAndVoiceOverIPC(t *testing.T) {
	url := newVoiceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()

	conn, _, err := dial(t, url+"?token="+testToken, testOrigin)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "")
	if _, _, err := conn.Read(ctx); err != nil { // status
		t.Fatal(err)
	}

	resp := callStorage(t, conn, ctx, "settings-1", "settings.get", nil)
	if resp.Error != nil {
		t.Fatalf("settings.get: %+v", resp.Error)
	}
	var read schema.SettingsGetResult
	raw, _ := json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &read); err != nil {
		t.Fatal(err)
	}
	if read.Settings == nil || read.Settings.WakePhrase != "Hey Jervis" || !read.Settings.VoiceEnabled {
		t.Fatalf("settings = %+v", read.Settings)
	}

	resp = callStorage(t, conn, ctx, "settings-2", "settings.set", map[string]any{
		"ttsEnabled": false,
		"wakePhrase": "Hey Jarvis",
	})
	if resp.Error != nil {
		t.Fatalf("settings.set: %+v", resp.Error)
	}
	var written schema.SettingsSetResult
	raw, _ = json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &written); err != nil {
		t.Fatal(err)
	}
	if written.Settings.TTSEnabled || written.Settings.WakePhrase != "Hey Jarvis" {
		t.Fatalf("settings = %+v", written.Settings)
	}

	// Invalid values are rejected as a whole; nothing is partially applied.
	resp = callStorage(t, conn, ctx, "settings-3", "settings.set", map[string]any{
		"hotkey": "not a hotkey",
	})
	if resp.Error == nil || resp.Error.Code != CodeInvalidParams {
		t.Fatalf("expected invalid params, got %+v", resp.Error)
	}

	resp = callStorage(t, conn, ctx, "start-1", "voice.start", map[string]any{"mode": "wake"})
	if resp.Error != nil {
		t.Fatalf("voice.start: %+v", resp.Error)
	}
	var started schema.VoiceStartResult
	raw, _ = json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &started); err != nil {
		t.Fatal(err)
	}
	if !started.Active || !started.Microphone || !started.WakeWord {
		t.Fatalf("voice.start = %+v", started)
	}

	wake := readEvent(t, conn, ctx, "wake")
	if wake["source"] != "wake-word" {
		t.Fatalf("wake = %+v", wake)
	}
	transcript := readEvent(t, conn, ctx, "transcript")
	if transcript["text"] != "hey jervis create a mobius band" || transcript["final"] != true {
		t.Fatalf("transcript = %+v", transcript)
	}
	second := readEvent(t, conn, ctx, "transcript")
	if second["text"] != "hey jervis save this creation" {
		t.Fatalf("second transcript = %+v", second)
	}

	resp = callStorage(t, conn, ctx, "settings-4", "settings.set", map[string]any{
		"ttsEnabled": true,
	})
	if resp.Error != nil {
		t.Fatalf("settings.set tts: %+v", resp.Error)
	}

	resp = callStorage(t, conn, ctx, "speak-1", "voice.speak", map[string]any{
		"text": "Saved this creation.",
	})
	if resp.Error != nil {
		t.Fatalf("voice.speak: %+v", resp.Error)
	}
	var spoken schema.VoiceSpeakResult
	raw, _ = json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &spoken); err != nil {
		t.Fatal(err)
	}
	if !spoken.Queued {
		t.Fatalf("voice.speak = %+v", spoken)
	}

	resp = callStorage(t, conn, ctx, "stop-1", "voice.stop", nil)
	if resp.Error != nil {
		t.Fatalf("voice.stop: %+v", resp.Error)
	}
	var stopped schema.VoiceStopResult
	raw, _ = json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &stopped); err != nil {
		t.Fatal(err)
	}
	if stopped.Active || stopped.State != voice.StateIdle {
		t.Fatalf("voice.stop = %+v", stopped)
	}
}

func TestVoiceSpeakFollowUpAndInterruptOverIPC(t *testing.T) {
	url := newVoiceServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()

	conn, _, err := dial(t, url+"?token="+testToken, testOrigin)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "")
	if _, _, err := conn.Read(ctx); err != nil { // status
		t.Fatal(err)
	}

	resp := callStorage(t, conn, ctx, "voice-start", "voice.start", map[string]any{"mode": "wake"})
	if resp.Error != nil {
		t.Fatalf("voice.start: %+v", resp.Error)
	}

	// An out-of-range follow-up timeout is rejected without speaking.
	resp = callStorage(t, conn, ctx, "speak-bad-timeout", "voice.speak", map[string]any{
		"text": "hello", "followUp": true, "followUpTimeoutMs": 500,
	})
	if resp.Error == nil || resp.Error.Code != CodeInvalidParams {
		t.Fatalf("invalid follow-up timeout = %+v", resp.Error)
	}

	resp = callStorage(t, conn, ctx, "speak-follow-up", "voice.speak", map[string]any{
		"text": "Sure, go ahead.", "followUp": true, "followUpTimeoutMs": 1000,
	})
	if resp.Error != nil {
		t.Fatalf("voice.speak: %+v", resp.Error)
	}
	var spoken schema.VoiceSpeakResult
	raw, _ := json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &spoken); err != nil {
		t.Fatal(err)
	}
	if !spoken.Queued || spoken.State != voice.StateSpeaking {
		t.Fatalf("voice.speak = %+v", spoken)
	}

	resp = callStorage(t, conn, ctx, "interrupt-1", "voice.interrupt", nil)
	if resp.Error != nil {
		t.Fatalf("voice.interrupt: %+v", resp.Error)
	}
	var interrupted schema.VoiceInterruptResult
	raw, _ = json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &interrupted); err != nil {
		t.Fatal(err)
	}
	if !interrupted.Active || interrupted.State != voice.StateIdle {
		t.Fatalf("voice.interrupt = %+v", interrupted)
	}
}
