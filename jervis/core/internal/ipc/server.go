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

	"github.com/jervis/jervis/core/internal/logging"
	"github.com/jervis/jervis/core/internal/schema"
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
}

// Server is an http.Handler that upgrades /ws to a WebSocket and speaks the
// Jervis request/response/event protocol.
type Server struct {
	cfg       Config
	startedAt time.Time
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
	return &Server{cfg: cfg, startedAt: time.Now().UTC()}, nil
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
	conn.SetReadLimit(1 << 20) // 1 MiB is far more than any command needs

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	s.cfg.Logger.Info("client connected", "origin", origin)
	defer s.cfg.Logger.Info("client disconnected", "origin", origin)

	out := &wsWriter{conn: conn}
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
	status := schema.StatusData{
		Core:      "ready",
		Version:   s.cfg.Version,
		Online:    false,
		StartedAt: s.startedAt.Format(time.RFC3339),
	}
	event := schema.ServerEvent{Event: "status", Data: status}
	if err := out.writeJSON(ctx, event); err != nil {
		s.cfg.Logger.Warn("failed to send status event", "err", err)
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
