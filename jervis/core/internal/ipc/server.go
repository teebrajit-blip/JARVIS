// Package ipc implements the loopback WebSocket transport between the Tauri
// shell / frontend and the core service. See docs/adr/0001-phase-1-ipc.md.
//
// Security model:
//   - the listener only binds 127.0.0.1
//   - every connection must present the per-launch token
//   - every connection must come from an allowed Origin (the Tauri app)
//   - every request is validated against packages/schemas before dispatch
package ipc

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/jervis/jervis/core/internal/ai"
	"github.com/jervis/jervis/core/internal/logging"
	"github.com/jervis/jervis/core/internal/schema"
	"github.com/jervis/jervis/core/internal/settings"
	"github.com/jervis/jervis/core/internal/storage"
	"github.com/jervis/jervis/core/internal/voice"
)

// JSON-RPC style error codes.
const (
	CodeParse          = -32700
	CodeInvalidRequest = -32600
	CodeMethodNotFound = -32601
	CodeInvalidParams  = -32602
	CodeInternal       = -32603
)

// Config configures a Server. Token is required; everything else has a sane
// default.
type Config struct {
	Token         string
	Origins       []string
	AllowNoOrigin bool
	Version       string
	Logger        *logging.Logger
	PingInterval  time.Duration
	// Storage is optional so transport tests can run without touching disk.
	Storage *storage.Store
	// Settings and Voice are optional so transport tests stay tiny. When both
	// are present the server exposes settings.* and voice.* and broadcasts
	// pipeline events.
	Settings *settings.Service
	Voice    *voice.Service
	// AI interprets unmatched text when online AI is enabled in settings.
	AI AIInterpreter
}

// AIInterpreter is the slice of the AI service the IPC layer needs. The
// production implementation is *ai.Service; tests may inject a fake.
type AIInterpreter interface {
	Interpret(ctx context.Context, text, sceneSummary string) ai.Result
	Chat(ctx context.Context, text, sceneSummary string, history []ai.ChatMessage) ai.Result
	Configured() bool
	CircuitOpen() bool
}

// Server is an http.Handler that upgrades /ws to a WebSocket and speaks the
// Jervis request/response/event protocol.
type Server struct {
	cfg       Config
	startedAt time.Time

	clientsMu sync.Mutex
	clients   map[*wsWriter]struct{}
	voiceOff  func()
}

// New validates the configuration and returns a ready server.
func New(cfg Config) (*Server, error) {
	if cfg.Token == "" {
		return nil, errors.New("ipc: a launch token is required")
	}
	if cfg.Logger == nil {
		cfg.Logger = logging.Discard()
	}
	if cfg.PingInterval <= 0 {
		cfg.PingInterval = 30 * time.Second
	}
	if cfg.Version == "" {
		cfg.Version = "dev"
	}
	server := &Server{
		cfg:       cfg,
		startedAt: time.Now().UTC(),
		clients:   map[*wsWriter]struct{}{},
	}
	if cfg.Voice != nil {
		server.voiceOff = cfg.Voice.Subscribe(server.handleVoiceEvent)
	}
	return server, nil
}

// Close unsubscribes from the voice pipeline. Tests use it; the production
// process exits immediately afterwards.
func (s *Server) Close() {
	if s.voiceOff != nil {
		s.voiceOff()
		s.voiceOff = nil
	}
}

// Handler returns the HTTP routes. Only /ws and /healthz exist.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", s.handleWS)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	return mux
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if !s.originAllowed(origin) {
		s.cfg.Logger.Warn("rejected connection: origin", "origin", origin)
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return
	}
	if !tokensEqual(extractToken(r), s.cfg.Token) {
		s.cfg.Logger.Warn("rejected connection: token")
		http.Error(w, "invalid token", http.StatusUnauthorized)
		return
	}

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		// Accept verifies same-origin by default, which cannot express the
		// tauri:// scheme. Origin is checked above instead.
		InsecureSkipVerify: true,
	})
	if err != nil {
		s.cfg.Logger.Warn("websocket accept failed", "err", err)
		return
	}
	defer conn.Close(websocket.StatusNormalClosure, "")
	// Commands are small; export.write carries base64 bytes from the webview,
	// so the limit must be generous enough for a 4K PNG.
	conn.SetReadLimit(64 << 20)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	s.cfg.Logger.Info("client connected", "origin", origin)
	defer s.cfg.Logger.Info("client disconnected", "origin", origin)

	out := &wsWriter{conn: conn}
	s.addClient(out)
	defer s.removeClient(out)
	s.sendStatus(ctx, out)

	go s.keepAlive(ctx, conn)

	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		if typ != websocket.MessageText {
			_ = conn.Close(websocket.StatusUnsupportedData, "text frames only")
			return
		}
		s.handleMessage(ctx, out, data)
	}
}

func (s *Server) sendStatus(ctx context.Context, out *wsWriter) {
	event := schema.ServerEvent{Event: "status", Data: s.statusData()}
	if err := out.writeJSON(ctx, event); err != nil {
		s.cfg.Logger.Warn("failed to send status event", "err", err)
	}
}

func (s *Server) statusData() schema.StatusData {
	aiEnabled := false
	if s.cfg.Settings != nil {
		aiEnabled = s.cfg.Settings.Get().OnlineAI
	}
	online := aiEnabled && s.cfg.AI != nil && s.cfg.AI.Configured() && !s.cfg.AI.CircuitOpen()
	aiStatus := "disabled"
	if aiEnabled {
		if online {
			aiStatus = "ready"
		} else {
			aiStatus = "offline"
		}
	}
	status := schema.StatusData{
		Core:      "ready",
		Version:   s.cfg.Version,
		Online:    online,
		AIEnabled: aiEnabled,
		AIStatus:  aiStatus,
		StartedAt: s.startedAt.Format(time.RFC3339),
	}
	if s.cfg.Voice != nil {
		snapshot := s.cfg.Voice.Snapshot()
		status.Microphone = snapshot.Microphone
		status.VoiceState = snapshot.State
		status.WakeWord = snapshot.WakeWord
		status.TTS = snapshot.TTS
	}
	return status
}

func (s *Server) addClient(out *wsWriter) {
	s.clientsMu.Lock()
	s.clients[out] = struct{}{}
	s.clientsMu.Unlock()
}

func (s *Server) removeClient(out *wsWriter) {
	s.clientsMu.Lock()
	delete(s.clients, out)
	s.clientsMu.Unlock()
}

// broadcast pushes one event to every connected client. A failed write drops
// that client; the read loop notices and closes it.
func (s *Server) broadcast(name string, data any) {
	s.clientsMu.Lock()
	clients := make([]*wsWriter, 0, len(s.clients))
	for client := range s.clients {
		clients = append(clients, client)
	}
	s.clientsMu.Unlock()
	if len(clients) == 0 {
		return
	}
	event := schema.ServerEvent{Event: name, Data: data}
	for _, client := range clients {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		err := client.writeJSON(ctx, event)
		cancel()
		if err != nil {
			s.removeClient(client)
		}
	}
}

func (s *Server) handleVoiceEvent(event voice.Event) {
	switch data := event.Data.(type) {
	case schema.WakeEventData:
		s.broadcast("wake", data)
	case schema.TranscriptEventData:
		s.broadcast("transcript", data)
	case schema.VoiceStateData:
		s.broadcast("voice-state", data)
		s.broadcast("status", s.statusData())
	}
}

func (s *Server) keepAlive(ctx context.Context, conn *websocket.Conn) {
	ticker := time.NewTicker(s.cfg.PingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			pingCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := conn.Ping(pingCtx)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

func (s *Server) handleMessage(ctx context.Context, out *wsWriter, data []byte) {
	if err := schema.ValidateRequest(data); err != nil {
		id := probeID(data)
		s.cfg.Logger.Warn("invalid request", "err", err)
		s.writeError(ctx, out, id, CodeInvalidRequest, "invalid request: "+err.Error())
		return
	}

	var req schema.RequestEnvelope
	if err := json.Unmarshal(data, &req); err != nil {
		s.writeError(ctx, out, probeID(data), CodeParse, "could not parse request")
		return
	}

	if s.handleAI(ctx, out, req) {
		return
	}
	if s.handleVoiceAndSettings(ctx, out, req) {
		return
	}
	if s.handleStorage(ctx, out, req) {
		return
	}

	switch req.Method {
	case "ping":
		var params schema.PingParams
		if req.Params != nil {
			raw, _ := json.Marshal(req.Params)
			if err := json.Unmarshal(raw, &params); err != nil {
				s.writeError(ctx, out, req.ID, CodeInvalidParams, "invalid ping params")
				return
			}
		}
		result := schema.PingResult{
			Pong: true,
			Time: time.Now().UTC().Format(time.RFC3339Nano),
			Echo: params.Echo,
		}
		s.writeResult(ctx, out, req.ID, result)

	default:
		s.writeError(ctx, out, req.ID, CodeMethodNotFound, "method not found: "+req.Method)
	}
}

func (s *Server) writeResult(ctx context.Context, out *wsWriter, id string, result any) {
	if err := out.writeJSON(ctx, schema.ResponseEnvelope{ID: id, Result: result}); err != nil {
		s.cfg.Logger.Warn("failed to write response", "err", err)
	}
}

func (s *Server) writeError(ctx context.Context, out *wsWriter, id string, code int, message string) {
	resp := schema.ResponseEnvelope{
		ID:    id,
		Error: &schema.ErrorBody{Code: code, Message: message},
	}
	if err := out.writeJSON(ctx, resp); err != nil {
		s.cfg.Logger.Warn("failed to write error response", "err", err)
	}
}

func (s *Server) originAllowed(origin string) bool {
	if origin == "" {
		return s.cfg.AllowNoOrigin
	}
	origin = strings.TrimSuffix(origin, "/")
	for _, allowed := range s.cfg.Origins {
		if strings.EqualFold(strings.TrimSuffix(allowed, "/"), origin) {
			return true
		}
	}
	return false
}

func extractToken(r *http.Request) string {
	if token := r.URL.Query().Get("token"); token != "" {
		return token
	}
	header := r.Header.Get("Authorization")
	if len(header) > 7 && strings.EqualFold(header[:7], "bearer ") {
		return strings.TrimSpace(header[7:])
	}
	return ""
}

// tokensEqual compares fixed-size digests so comparison time does not reveal
// the token length or prefix.
func tokensEqual(a, b string) bool {
	da := sha256.Sum256([]byte(a))
	db := sha256.Sum256([]byte(b))
	return subtle.ConstantTimeCompare(da[:], db[:]) == 1
}

func probeID(data []byte) string {
	var probe struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(data, &probe)
	return probe.ID
}

type wsWriter struct {
	conn *websocket.Conn
	mu   sync.Mutex
}

func (w *wsWriter) writeJSON(ctx context.Context, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.conn.Write(ctx, websocket.MessageText, data)
}
