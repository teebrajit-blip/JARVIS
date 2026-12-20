// Package ai owns the online command interpreter boundary. Providers turn
// unmatched command text and a bounded scene summary into a CommandEnvelope;
// the service validates that output again and never mutates the scene. Online
// AI is optional (off by default) and every failure degrades to offline local
// commands with a short user-facing message.
package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/jervis/jervis/core/internal/logging"
	"github.com/jervis/jervis/core/internal/schema"
)

// ErrOffline means online AI is disabled or unreachable.
var ErrOffline = errors.New("ai: offline")

// ErrNotConfigured means no interpreter is available (missing key or model).
var ErrNotConfigured = errors.New("ai: not configured")

// Commands is a raw CommandEnvelope JSON produced by a provider. It is only
// trusted after schema validation and normalization.
type Commands = json.RawMessage

// Interpreter converts command text and a scene summary into a command
// envelope. Gemini is the first implementation; a local model could replace it
// without touching the IPC contract or Action Engine.
type Interpreter interface {
	Interpret(ctx context.Context, text, sceneSummary string) (Commands, error)
}

// ChatMessage is one prior user or assistant turn sent to a chat provider as
// bounded conversation context. System prompts are never built from it.
type ChatMessage struct {
	Role string `json:"role"`
	Text string `json:"text"`
}

// ChatInterpreter is an optional capability of an Interpreter that can return
// a plain-text assistant reply, optional commands, or both. Interpreters that
// only implement Interpret are wrapped as a reply-less command result.
type ChatInterpreter interface {
	Chat(ctx context.Context, text, sceneSummary string, history []ChatMessage) (Commands, error)
}

// Result statuses shared with the frontend schema.
const (
	StatusOK          = "ok"
	StatusDisabled    = "disabled"
	StatusUnavailable = "unavailable"
	StatusInvalid     = "invalid"
)

// User-facing messages; errors never include raw stack traces or provider
// internals.
const (
	MessageDisabled        = "Online AI is disabled; using offline commands."
	MessageUnavailable     = "I couldn't reach Gemini, using offline commands."
	MessageInvalid         = "I didn't understand that."
	MessageEmpty           = "Type a command first."
	MessageChatDisabled    = "Online AI is off, so I can only run local commands."
	MessageChatUnavailable = "I couldn't reach Gemini right now."
)

// Result is the payload of ai.interpret. It matches the generated
// AiInterpretResult JSON schema.
type Result struct {
	SchemaVersion int             `json:"schemaVersion"`
	Status        string          `json:"status"`
	Commands      json.RawMessage `json:"commands,omitempty"`
	Reply         string          `json:"reply,omitempty"`
	Message       string          `json:"message"`
}

// AuditSink stores a local record of what was sent and what came back. It must
// never receive API keys.
type AuditSink interface {
	RecordAIExchange(text, sceneSummary, status, rawOutput, message string) error
}

// TransientError marks a provider failure that may be retried once.
type TransientError struct {
	Err error
}

func (e *TransientError) Error() string {
	if e == nil || e.Err == nil {
		return "ai: transient provider error"
	}
	return e.Err.Error()
}

func (e *TransientError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}

// ServiceConfig configures resilience around any Interpreter. Model name and
// temperature are configuration of the provider, never stored here.
type ServiceConfig struct {
	// Timeout bounds one provider attempt. Defaults to 8 seconds.
	Timeout time.Duration
	// RetryBackoff waits once before a single retry. Defaults to 250 ms.
	RetryBackoff time.Duration
	// MaxAttempts includes the first try; values below 1 use 2 (one retry).
	MaxAttempts int
	// MaxFailures opens the circuit breaker. Values below 1 use 3.
	MaxFailures int
	// CircuitCooldown is how long the breaker stays open. Defaults to 30 s.
	CircuitCooldown time.Duration
	// Now is injectable for tests.
	Now func() time.Time
	// Validate is injectable for tests; defaults to schema.ValidateCommand.
	Validate func([]byte) error
}

// Service wraps an Interpreter with validation, retry, timeout, circuit
// breaking and local auditing.
type Service struct {
	interpreter Interpreter
	audit       AuditSink
	logger      *logging.Logger
	cfg         ServiceConfig
	now         func() time.Time

	mu                  sync.Mutex
	consecutiveFailures int
	openUntil           time.Time
}

// NewService creates the AI service. A nil interpreter is allowed and reports
// unavailable without making any network call.
func NewService(interpreter Interpreter, cfg ServiceConfig, audit AuditSink, logger *logging.Logger) *Service {
	if cfg.Timeout <= 0 {
		cfg.Timeout = 8 * time.Second
	}
	if cfg.RetryBackoff < 0 {
		cfg.RetryBackoff = 0
	}
	if cfg.RetryBackoff == 0 {
		cfg.RetryBackoff = 250 * time.Millisecond
	}
	if cfg.MaxAttempts <= 0 {
		cfg.MaxAttempts = 2
	}
	if cfg.MaxFailures <= 0 {
		cfg.MaxFailures = 3
	}
	if cfg.CircuitCooldown <= 0 {
		cfg.CircuitCooldown = 30 * time.Second
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	if cfg.Validate == nil {
		cfg.Validate = schema.ValidateCommand
	}
	if logger == nil {
		logger = logging.Discard()
	}
	return &Service{
		interpreter: interpreter,
		audit:       audit,
		logger:      logger,
		cfg:         cfg,
		now:         now,
	}
}

// Configured reports whether an interpreter is wired (key and model present).
func (s *Service) Configured() bool {
	return s != nil && s.interpreter != nil
}

// CircuitOpen reports whether repeated failures have temporarily disabled
// online calls. Once the cooldown expires the next call probes the provider.
func (s *Service) CircuitOpen() bool {
	if s == nil {
		return true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.openUntil.IsZero() && s.now().Before(s.openUntil)
}

// Interpret converts text into validated commands. It never mutates a scene.
func (s *Service) Interpret(ctx context.Context, text, sceneSummary string) Result {
	text = strings.TrimSpace(text)
	if text == "" {
		return Result{SchemaVersion: 1, Status: StatusInvalid, Message: MessageEmpty}
	}
	if len([]rune(text)) > 2000 || len(sceneSummary) > 2048 {
		return Result{SchemaVersion: 1, Status: StatusInvalid, Message: MessageInvalid}
	}
	if s == nil || s.interpreter == nil {
		return Result{SchemaVersion: 1, Status: StatusUnavailable, Message: MessageUnavailable}
	}
	if s.CircuitOpen() {
		s.logger.Warn("online AI circuit is open; using offline commands")
		return Result{SchemaVersion: 1, Status: StatusUnavailable, Message: MessageUnavailable}
	}

	var (
		lastErr     error
		rawCommands Commands
	)
	for attempt := 1; attempt <= s.cfg.MaxAttempts; attempt++ {
		attemptCtx, cancel := context.WithTimeout(ctx, s.cfg.Timeout)
		commands, err := s.interpreter.Interpret(attemptCtx, text, sceneSummary)
		cancel()
		if err == nil {
			rawCommands = commands
			lastErr = nil
			break
		}
		lastErr = err
		if attempt < s.cfg.MaxAttempts && isTransient(err) && ctx.Err() == nil {
			s.logger.Warn("online AI attempt failed; retrying once", "attempt", attempt)
			sleep := time.NewTimer(s.cfg.RetryBackoff)
			select {
			case <-ctx.Done():
				sleep.Stop()
			case <-sleep.C:
			}
			if ctx.Err() != nil {
				break
			}
			continue
		}
		break
	}

	if lastErr != nil {
		s.recordFailure()
		s.logger.Warn("online AI unavailable", "err", lastErr)
		s.recordAudit(text, sceneSummary, StatusUnavailable, "", MessageUnavailable)
		return Result{SchemaVersion: 1, Status: StatusUnavailable, Message: MessageUnavailable}
	}

	if err := s.cfg.Validate(rawCommands); err != nil {
		// Invalid output is a provider failure for the breaker too, but it is
		// rejected and logged locally without retrying the same model call.
		s.recordFailure()
		s.logger.Warn("rejected online AI output", "err", err)
		s.recordAudit(text, sceneSummary, StatusInvalid, string(rawCommands), MessageInvalid)
		return Result{SchemaVersion: 1, Status: StatusInvalid, Message: MessageInvalid}
	}

	normalized, err := normalizeCommands(rawCommands, text)
	if err != nil {
		s.recordFailure()
		s.recordAudit(text, sceneSummary, StatusInvalid, string(rawCommands), MessageInvalid)
		return Result{SchemaVersion: 1, Status: StatusInvalid, Message: MessageInvalid}
	}
	s.recordSuccess()
	s.recordAudit(text, sceneSummary, StatusOK, string(rawCommands), "")
	return Result{
		SchemaVersion: 1,
		Status:        StatusOK,
		Commands:      normalized,
		Message:       "",
	}
}

// ChatResult returns a plain-text reply with optional validated commands.
// The provider output is parsed strictly; commands still pass the exact same
// schema validation and normalization as ai.interpret. The service never
// executes code or mutates the scene.
type chatOutput struct {
	Reply    string          `json:"reply"`
	Commands json.RawMessage `json:"commands"`
}

// Chat runs the optional general-assistant turn. Recent history is bounded and
// validated before it can leave the machine; invalid history is rejected
// without calling the provider.
func (s *Service) Chat(ctx context.Context, text, sceneSummary string, history []ChatMessage) Result {
	invalid := func(raw string) Result {
		if s != nil {
			s.recordFailure()
			s.logger.Warn("rejected online AI chat output")
			s.recordAudit(text, sceneSummary, StatusInvalid, raw, MessageInvalid)
		}
		return Result{SchemaVersion: 1, Status: StatusInvalid, Message: MessageInvalid}
	}

	text = strings.TrimSpace(text)
	if text == "" || len([]rune(text)) > 2000 || len(sceneSummary) > 2048 {
		return Result{SchemaVersion: 1, Status: StatusInvalid, Message: MessageInvalid}
	}
	cleanHistory, ok := validateChatHistory(history)
	if !ok {
		return Result{SchemaVersion: 1, Status: StatusInvalid, Message: MessageInvalid}
	}
	if s == nil || s.interpreter == nil {
		return Result{SchemaVersion: 1, Status: StatusUnavailable, Message: MessageChatUnavailable}
	}
	if s.CircuitOpen() {
		s.logger.Warn("online AI circuit is open; using offline commands")
		return Result{SchemaVersion: 1, Status: StatusUnavailable, Message: MessageChatUnavailable}
	}

	var (
		lastErr   error
		rawOutput Commands
	)
	for attempt := 1; attempt <= s.cfg.MaxAttempts; attempt++ {
		attemptCtx, cancel := context.WithTimeout(ctx, s.cfg.Timeout)
		var (
			output Commands
			err    error
		)
		if chat, ok := s.interpreter.(ChatInterpreter); ok {
			output, err = chat.Chat(attemptCtx, text, sceneSummary, cleanHistory)
		} else {
			var commands Commands
			commands, err = s.interpreter.Interpret(attemptCtx, text, sceneSummary)
			if err == nil {
				output, err = json.Marshal(map[string]json.RawMessage{"commands": commands})
			}
		}
		cancel()
		if err == nil {
			rawOutput = output
			lastErr = nil
			break
		}
		lastErr = err
		if attempt < s.cfg.MaxAttempts && isTransient(err) && ctx.Err() == nil {
			s.logger.Warn("online AI chat attempt failed; retrying once", "attempt", attempt)
			sleep := time.NewTimer(s.cfg.RetryBackoff)
			select {
			case <-ctx.Done():
				sleep.Stop()
			case <-sleep.C:
			}
			if ctx.Err() != nil {
				break
			}
			continue
		}
		break
	}
	if lastErr != nil {
		s.recordFailure()
		s.logger.Warn("online AI chat unavailable", "err", lastErr)
		s.recordAudit(text, sceneSummary, StatusUnavailable, "", MessageChatUnavailable)
		return Result{SchemaVersion: 1, Status: StatusUnavailable, Message: MessageChatUnavailable}
	}

	var parsed chatOutput
	if err := json.Unmarshal(rawOutput, &parsed); err != nil {
		return invalid(string(rawOutput))
	}
	reply := strings.TrimSpace(parsed.Reply)
	if len([]rune(reply)) > 2000 {
		return invalid(string(rawOutput))
	}
	var commands json.RawMessage
	if rawCommands := strings.TrimSpace(string(parsed.Commands)); rawCommands != "" && rawCommands != "null" {
		if err := s.cfg.Validate(parsed.Commands); err != nil {
			return invalid(string(rawOutput))
		}
		normalized, err := normalizeCommands(parsed.Commands, text)
		if err != nil {
			return invalid(string(rawOutput))
		}
		commands = normalized
	}
	if reply == "" && len(commands) == 0 {
		return invalid(string(rawOutput))
	}
	s.recordSuccess()
	s.recordAudit(text, sceneSummary, StatusOK, string(rawOutput), "")
	return Result{
		SchemaVersion: 1,
		Status:        StatusOK,
		Reply:         reply,
		Commands:      commands,
		Message:       "",
	}
}

func validateChatHistory(history []ChatMessage) ([]ChatMessage, bool) {
	if len(history) > 12 {
		return nil, false
	}
	clean := make([]ChatMessage, 0, len(history))
	for _, message := range history {
		role := strings.TrimSpace(message.Role)
		if role != "user" && role != "assistant" {
			return nil, false
		}
		text := strings.TrimSpace(message.Text)
		if text == "" || len([]rune(text)) > 2000 {
			return nil, false
		}
		clean = append(clean, ChatMessage{Role: role, Text: text})
	}
	return clean, true
}

func isTransient(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var transient *TransientError
	return errors.As(err, &transient)
}

func normalizeCommands(raw json.RawMessage, text string) (json.RawMessage, error) {
	var envelope map[string]any
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return nil, fmt.Errorf("ai: command output is not an object: %w", err)
	}
	envelope["source"] = "ai"
	envelope["rawText"] = text
	normalized, err := json.Marshal(envelope)
	if err != nil {
		return nil, err
	}
	// Re-validate after normalization so the value handed to IPC/frontend is
	// exactly the value the Go schema trusts.
	if err := schema.ValidateCommand(normalized); err != nil {
		return nil, err
	}
	return normalized, nil
}

func (s *Service) recordFailure() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.consecutiveFailures++
	if s.consecutiveFailures >= s.cfg.MaxFailures {
		s.openUntil = s.now().Add(s.cfg.CircuitCooldown)
		s.consecutiveFailures = 0
		s.logger.Warn("online AI circuit opened", "cooldown", s.cfg.CircuitCooldown.String())
	}
}

func (s *Service) recordSuccess() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.consecutiveFailures = 0
	s.openUntil = time.Time{}
}

func (s *Service) recordAudit(text, summary, status, rawOutput, message string) {
	if s.audit == nil {
		return
	}
	if err := s.audit.RecordAIExchange(text, summary, status, rawOutput, message); err != nil {
		s.logger.Warn("could not write local AI audit row", "err", err)
	}
}
