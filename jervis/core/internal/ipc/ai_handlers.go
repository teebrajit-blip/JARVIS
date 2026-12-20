// Online AI RPC methods. ai.interpret is the only path from unmatched user
// text to Gemini: the core enforces the opt-in setting, validates params and
// output, audits locally and never touches the scene. ai.log exposes the local
// audit rows so the settings panel can show exactly what was sent.
package ipc

import (
	"context"
	"encoding/json"
	"time"

	"github.com/jervis/jervis/core/internal/ai"
	"github.com/jervis/jervis/core/internal/schema"
)

func (s *Server) handleAI(ctx context.Context, out *wsWriter, req schema.RequestEnvelope) bool {
	switch req.Method {
	case "ai.interpret":
		if req.Params == nil {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "ai.interpret needs text and sceneSummary")
			return true
		}
		raw, err := json.Marshal(req.Params)
		if err != nil || schema.ValidateAIInterpretParams(raw) != nil {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "invalid ai.interpret params")
			return true
		}
		var params schema.AiInterpretParams
		if err := json.Unmarshal(raw, &params); err != nil {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "invalid ai.interpret params")
			return true
		}

		// Core-side guard: even a direct loopback client can never reach the
		// provider while the user has online AI switched off.
		if s.cfg.Settings == nil || !s.cfg.Settings.Get().OnlineAI {
			s.writeResult(ctx, out, req.ID, ai.Result{
				SchemaVersion: 1,
				Status:        ai.StatusDisabled,
				Message:       ai.MessageDisabled,
			})
			return true
		}
		if s.cfg.AI == nil {
			s.writeResult(ctx, out, req.ID, ai.Result{
				SchemaVersion: 1,
				Status:        ai.StatusUnavailable,
				Message:       ai.MessageUnavailable,
			})
			return true
		}

		result := s.cfg.AI.Interpret(ctx, params.Text, params.SceneSummary)
		s.writeResult(ctx, out, req.ID, result)
		// The circuit state may have changed; keep the top bar in sync.
		s.broadcast("status", s.statusData())
		return true

	case "ai.chat":
		if req.Params == nil {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "ai.chat needs text and sceneSummary")
			return true
		}
		raw, err := json.Marshal(req.Params)
		if err != nil || schema.ValidateAIChatParams(raw) != nil {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "invalid ai.chat params")
			return true
		}
		var params schema.AiChatParams
		if err := json.Unmarshal(raw, &params); err != nil {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "invalid ai.chat params")
			return true
		}
		if s.cfg.Settings == nil || !s.cfg.Settings.Get().OnlineAI {
			s.writeResult(ctx, out, req.ID, ai.Result{
				SchemaVersion: 1,
				Status:        ai.StatusDisabled,
				Message:       ai.MessageChatDisabled,
			})
			return true
		}
		if s.cfg.AI == nil {
			s.writeResult(ctx, out, req.ID, ai.Result{
				SchemaVersion: 1,
				Status:        ai.StatusUnavailable,
				Message:       ai.MessageChatUnavailable,
			})
			return true
		}
		history := make([]ai.ChatMessage, 0, len(params.History))
		for _, message := range params.History {
			history = append(history, ai.ChatMessage{Role: message.Role, Text: message.Text})
		}
		result := s.cfg.AI.Chat(ctx, params.Text, params.SceneSummary, history)
		s.writeResult(ctx, out, req.ID, result)
		s.broadcast("status", s.statusData())
		return true

	case "ai.log":
		if s.cfg.Storage == nil {
			s.writeError(ctx, out, req.ID, CodeInternal, "local AI log is not available")
			return true
		}
		limit := 20
		if req.Params != nil {
			raw, err := json.Marshal(req.Params)
			if err != nil {
				s.writeError(ctx, out, req.ID, CodeInvalidParams, "invalid ai.log params")
				return true
			}
			var params schema.AiLogParams
			if err := json.Unmarshal(raw, &params); err != nil {
				s.writeError(ctx, out, req.ID, CodeInvalidParams, "invalid ai.log params")
				return true
			}
			if params.Limit != 0 && (params.Limit < 1 || params.Limit > 50) {
				s.writeError(ctx, out, req.ID, CodeInvalidParams, "ai.log limit must be between 1 and 50")
				return true
			}
			if params.Limit > 0 {
				limit = params.Limit
			}
		}
		records, err := s.cfg.Storage.RecentAILog(limit)
		if err != nil {
			s.cfg.Logger.Warn("could not read local AI log", "err", err)
			s.writeError(ctx, out, req.ID, CodeInternal, "could not read local AI log")
			return true
		}
		entries := make([]schema.AiLogEntry, 0, len(records))
		for _, record := range records {
			entries = append(entries, schema.AiLogEntry{
				ID:           int(record.ID),
				At:           record.At.UTC().Format(time.RFC3339),
				Text:         record.Text,
				SceneSummary: record.SceneSummary,
				Status:       record.Status,
				RawOutput:    record.RawOutput,
				Message:      record.Message,
			})
		}
		s.writeResult(ctx, out, req.ID, schema.AiLogResult{Entries: entries})
		return true
	}
	return false
}
