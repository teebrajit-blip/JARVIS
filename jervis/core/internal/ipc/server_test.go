package ipc

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/jervis/jervis/core/internal/logging"
	"github.com/jervis/jervis/core/internal/schema"
)

const (
	testToken  = "correct-horse-battery-staple"
	testOrigin = "http://localhost:1420"
)

func newTestServer(t *testing.T) (*httptest.Server, *Server) {
	t.Helper()
	srv, err := New(Config{
		Token:        testToken,
		Origins:      []string{testOrigin},
		Version:      "test",
		Logger:       logging.Discard(),
		PingInterval: time.Minute,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return ts, srv
}

func wsURL(ts *httptest.Server, query string) string {
	url := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	if query != "" {
		url += "?" + query
	}
	return url
}

func dial(t *testing.T, url, origin string) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	header := http.Header{}
	if origin != "" {
		header.Set("Origin", origin)
	}
	return websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: header})
}

func TestRejectsMissingToken(t *testing.T) {
	ts, _ := newTestServer(t)
	conn, resp, err := dial(t, wsURL(ts, ""), testOrigin)
	if err == nil {
		conn.Close(websocket.StatusNormalClosure, "")
		t.Fatal("expected dial to fail without a token")
	}
	if resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %v", resp)
	}
}

func TestRejectsWrongToken(t *testing.T) {
	ts, _ := newTestServer(t)
	conn, resp, err := dial(t, wsURL(ts, "token=wrong"), testOrigin)
	if err == nil {
		conn.Close(websocket.StatusNormalClosure, "")
		t.Fatal("expected dial to fail with a wrong token")
	}
	if resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %v", resp)
	}
}

func TestRejectsBadOrigin(t *testing.T) {
	ts, _ := newTestServer(t)
	conn, resp, err := dial(t, wsURL(ts, "token="+testToken), "https://evil.example")
	if err == nil {
		conn.Close(websocket.StatusNormalClosure, "")
		t.Fatal("expected dial to fail from an untrusted origin")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403, got %v", resp)
	}
}

func TestRejectsMissingOriginByDefault(t *testing.T) {
	ts, _ := newTestServer(t)
	conn, resp, err := dial(t, wsURL(ts, "token="+testToken), "")
	if err == nil {
		conn.Close(websocket.StatusNormalClosure, "")
		t.Fatal("expected dial to fail without an Origin header")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403, got %v", resp)
	}
}

func TestPingRoundTripAndStatusEvent(t *testing.T) {
	ts, _ := newTestServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	conn, _, err := dial(t, wsURL(ts, "token="+testToken), testOrigin)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "")

	// The first message after connecting must be event:status.
	typ, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read status: %v", err)
	}
	if typ != websocket.MessageText {
		t.Fatalf("expected text frame, got %v", typ)
	}
	var event schema.ServerEvent
	if err := json.Unmarshal(data, &event); err != nil {
		t.Fatalf("decode event: %v", err)
	}
	if event.Event != "status" {
		t.Fatalf("expected status event, got %q", event.Event)
	}

	// Then a ping must return pong and echo, with the same request id.
	req := schema.RequestEnvelope{
		ID:     "req-1",
		Method: "ping",
		Params: map[string]any{"echo": "hello"},
	}
	payload, _ := json.Marshal(req)
	if err := conn.Write(ctx, websocket.MessageText, payload); err != nil {
		t.Fatalf("write ping: %v", err)
	}

	_, data, err = conn.Read(ctx)
	if err != nil {
		t.Fatalf("read ping response: %v", err)
	}
	var resp schema.ResponseEnvelope
	if err := json.Unmarshal(data, &resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if resp.ID != req.ID {
		t.Fatalf("expected id %q, got %q", req.ID, resp.ID)
	}
	if resp.Error != nil {
		t.Fatalf("unexpected error: %+v", resp.Error)
	}

	raw, _ := json.Marshal(resp.Result)
	var result schema.PingResult
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatalf("decode ping result: %v", err)
	}
	if !result.Pong {
		t.Fatal("expected pong=true")
	}
	if result.Echo != "hello" {
		t.Fatalf("expected echo=hello, got %q", result.Echo)
	}
	if _, err := time.Parse(time.RFC3339Nano, result.Time); err != nil {
		t.Fatalf("time is not RFC3339: %q", result.Time)
	}
}

func TestUnknownMethodReturnsError(t *testing.T) {
	ts, _ := newTestServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	conn, _, err := dial(t, wsURL(ts, "token="+testToken), testOrigin)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "")

	if _, _, err := conn.Read(ctx); err != nil { // drain status event
		t.Fatalf("read status: %v", err)
	}

	payload, _ := json.Marshal(schema.RequestEnvelope{ID: "req-2", Method: "nope"})
	if err := conn.Write(ctx, websocket.MessageText, payload); err != nil {
		t.Fatalf("write: %v", err)
	}

	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	var resp schema.ResponseEnvelope
	if err := json.Unmarshal(data, &resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if resp.Error == nil {
		t.Fatal("expected an error body")
	}
	if resp.Error.Code != CodeMethodNotFound {
		t.Fatalf("expected code %d, got %d", CodeMethodNotFound, resp.Error.Code)
	}
}

func TestInvalidRequestIsRejected(t *testing.T) {
	ts, _ := newTestServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	conn, _, err := dial(t, wsURL(ts, "token="+testToken), testOrigin)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "")

	if _, _, err := conn.Read(ctx); err != nil {
		t.Fatalf("read status: %v", err)
	}

	if err := conn.Write(ctx, websocket.MessageText, []byte(`{"id":"x"}`)); err != nil {
		t.Fatalf("write: %v", err)
	}

	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	var resp schema.ResponseEnvelope
	if err := json.Unmarshal(data, &resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if resp.Error == nil || resp.Error.Code != CodeInvalidRequest {
		t.Fatalf("expected invalid request error, got %+v", resp.Error)
	}
}
