// Voice and settings RPC methods. Settings are validated as one typed object
// before they are persisted, then applied to the live voice pipeline.
package ipc

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jervis/jervis/core/internal/schema"
	"github.com/jervis/jervis/core/internal/settings"
	"github.com/jervis/jervis/core/internal/storage"
	"github.com/jervis/jervis/core/internal/voice"
)

var knownSettingKeys = map[string]bool{
	"voiceEnabled":        true,
	"wakeWordEnabled":     true,
	"wakePhrase":          true,
	"ttsEnabled":          true,
	"ttsVoice":            true,
	"debugLogTranscripts": true,
	"hotkey":              true,
	"autostart":           true,
	"onlineAI":            true,
}

func (s *Server) handleVoiceAndSettings(ctx context.Context, out *wsWriter, req schema.RequestEnvelope) bool {
	decode := func(target any) error {
		raw, err := json.Marshal(req.Params)
		if err != nil {
			return err
		}
		return json.Unmarshal(raw, target)
	}

	switch req.Method {
	case "settings.get":
		if s.cfg.Settings == nil {
			return false
		}
		var params schema.SettingsGetParams
		if req.Params != nil {
			if err := decode(&params); err != nil {
				s.writeError(ctx, out, req.ID, CodeInvalidParams, "invalid settings.get params")
				return true
			}
		}
		key := strings.TrimSpace(params.Key)
		if key == "" {
			s.writeResult(ctx, out, req.ID, schema.SettingsGetResult{Settings: ptr(s.cfg.Settings.Get())})
			return true
		}
		value, err := s.cfg.Settings.Value(key)
		if err == nil {
			s.writeResult(ctx, out, req.ID, schema.SettingsGetResult{Key: key, Value: value})
			return true
		}
		if !errors.Is(err, settings.ErrUnknownKey) {
			s.writeError(ctx, out, req.ID, CodeInternal, "could not read settings")
			return true
		}
		// Fall back to the generic table for keys that are not voice fields.
		if s.cfg.Storage != nil {
			raw, readErr := s.cfg.Storage.Setting(key)
			if readErr == nil {
				s.writeResult(ctx, out, req.ID, schema.SettingsGetResult{Key: key, Value: raw})
				return true
			}
			if errors.Is(readErr, storage.ErrNotFound) {
				s.writeResult(ctx, out, req.ID, schema.SettingsGetResult{Key: key})
				return true
			}
		}
		s.writeError(ctx, out, req.ID, CodeInvalidParams, "unknown settings key: "+key)
		return true

	case "settings.set":
		if s.cfg.Settings == nil {
			return false
		}
		patch := map[string]json.RawMessage{}
		if err := decode(&patch); err != nil || len(patch) == 0 {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "settings.set needs at least one setting")
			return true
		}

		// Legacy single key/value form, still used by phase 5 clients.
		if legacyKey, ok := patch["key"]; ok {
			var key string
			if err := json.Unmarshal(legacyKey, &key); err != nil || key == "" {
				s.writeError(ctx, out, req.ID, CodeInvalidParams, "settings.set key must be a string")
				return true
			}
			value, hasValue := patch["value"]
			if !hasValue {
				s.writeError(ctx, out, req.ID, CodeInvalidParams, "settings.set needs a value with key")
				return true
			}
			if !knownSettingKeys[key] {
				if s.cfg.Storage == nil {
					s.writeError(ctx, out, req.ID, CodeInvalidParams, "unknown settings key: "+key)
					return true
				}
				if err := s.cfg.Storage.SetSetting(key, value); err != nil {
					s.writeStorageError(ctx, out, req.ID, err)
					return true
				}
				s.writeResult(ctx, out, req.ID, map[string]any{"ok": true})
				return true
			}
			updated, err := s.cfg.Settings.Update(map[string]json.RawMessage{key: value})
			if err != nil {
				s.writeError(ctx, out, req.ID, CodeInvalidParams, err.Error())
				return true
			}
			s.applySettings(updated)
			s.writeResult(ctx, out, req.ID, schema.SettingsSetResult{Ok: true, Settings: updated})
			return true
		}

		typed := map[string]json.RawMessage{}
		for key, value := range patch {
			if key == "key" || key == "value" {
				continue
			}
			if !knownSettingKeys[key] {
				s.writeError(ctx, out, req.ID, CodeInvalidParams, "unknown settings key: "+key)
				return true
			}
			typed[key] = value
		}
		if len(typed) == 0 {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "settings.set needs at least one voice setting")
			return true
		}
		updated, err := s.cfg.Settings.Update(typed)
		if err != nil {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, err.Error())
			return true
		}
		s.applySettings(updated)
		s.writeResult(ctx, out, req.ID, schema.SettingsSetResult{Ok: true, Settings: updated})
		return true

	case "voice.start":
		if s.cfg.Voice == nil {
			s.writeError(ctx, out, req.ID, CodeInternal, "the voice pipeline is not available")
			return true
		}
		var params schema.VoiceStartParams
		if req.Params != nil {
			if err := decode(&params); err != nil {
				s.writeError(ctx, out, req.ID, CodeInvalidParams, "invalid voice.start params")
				return true
			}
		}
		mode := strings.TrimSpace(params.Mode)
		if mode == "" {
			mode = voice.ModeWake
		}
		if mode != voice.ModeWake && mode != voice.ModePushToTalk {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "voice.start mode must be wake or push-to-talk")
			return true
		}
		snapshot := s.cfg.Voice.Start(mode)
		s.broadcast("status", s.statusData())
		s.writeResult(ctx, out, req.ID, schema.VoiceStartResult{
			Active:     snapshot.Active,
			Mode:       snapshot.Mode,
			Microphone: snapshot.Microphone,
			WakeWord:   snapshot.WakeWord,
			State:      snapshot.State,
			Reason:     snapshot.Reason,
		})
		return true

	case "voice.stop":
		if s.cfg.Voice == nil {
			s.writeError(ctx, out, req.ID, CodeInternal, "the voice pipeline is not available")
			return true
		}
		snapshot := s.cfg.Voice.Stop()
		s.broadcast("status", s.statusData())
		s.writeResult(ctx, out, req.ID, schema.VoiceStopResult{
			Active: snapshot.Active,
			State:  snapshot.State,
			Reason: snapshot.Reason,
		})
		return true

	case "voice.speak":
		if s.cfg.Voice == nil {
			s.writeError(ctx, out, req.ID, CodeInternal, "the voice pipeline is not available")
			return true
		}
		var params schema.VoiceSpeakParams
		if err := decode(&params); err != nil || strings.TrimSpace(params.Text) == "" {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "voice.speak needs text")
			return true
		}
		if len([]rune(params.Text)) > 600 {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "voice.speak text is too long")
			return true
		}
		if params.FollowUpTimeoutMs != 0 &&
			(params.FollowUpTimeoutMs < 1000 || params.FollowUpTimeoutMs > 30000) {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "followUpTimeoutMs must be between 1000 and 30000")
			return true
		}
		snapshot := s.cfg.Voice.SpeakWithOptions(params.Text, voice.SpeakOptions{
			FollowUp:        params.FollowUp,
			FollowUpTimeout: time.Duration(params.FollowUpTimeoutMs) * time.Millisecond,
		})
		s.broadcast("status", s.statusData())
		reason := snapshot.Reason
		if snapshot.State != voice.StateSpeaking && reason == "" {
			reason = "speech is disabled or unavailable"
		}
		s.writeResult(ctx, out, req.ID, schema.VoiceSpeakResult{
			Queued: snapshot.State == voice.StateSpeaking,
			State:  snapshot.State,
			Reason: reason,
		})
		return true

	case "voice.interrupt":
		if s.cfg.Voice == nil {
			s.writeError(ctx, out, req.ID, CodeInternal, "the voice pipeline is not available")
			return true
		}
		snapshot := s.cfg.Voice.Interrupt()
		s.broadcast("status", s.statusData())
		s.writeResult(ctx, out, req.ID, schema.VoiceInterruptResult{
			Active: snapshot.Active,
			State:  snapshot.State,
			Reason: snapshot.Reason,
		})
		return true
	}
	return false
}

func (s *Server) applySettings(next schema.VoiceSettings) {
	if s.cfg.Voice != nil {
		s.cfg.Voice.Reload(next)
	}
	s.broadcast("status", s.statusData())
}

func ptr[T any](value T) *T { return &value }
