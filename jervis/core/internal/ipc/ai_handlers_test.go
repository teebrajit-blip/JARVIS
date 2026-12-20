package ipc

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/jervis/jervis/core/internal/ai"
	"github.com/jervis/jervis/core/internal/logging"
	"github.com/jervis/jervis/core/internal/schema"
	"github.com/jervis/jervis/core/internal/settings"
	"github.com/jervis/jervis/core/internal/storage"
)

const testAICommand = `{"schemaVersion":1,"source":"ai","rawText":"hi","actions":[{"type":"CREATE_OBJECT","objectType":"cube"}]}`

type fakeInterpreter struct {
	mu        sync.Mutex
	calls     int
	lastText  string
	lastSum   string
	lastChat  string
	chatCalls int
	chatHist  []ai.ChatMessage
	fn        func(text, summary string) (ai.Commands, error)
	chatFn    func(text, summary string, history []ai.ChatMessage) ai.Result
}

func (f *fakeInterpreter) Interpret(_ context.Context, text, summary string) (ai.Commands, error) {
	f.mu.Lock()
	f.calls++
	f.lastText = text
	f.lastSum = summary
	fn := f.fn
	f.mu.Unlock()
	return fn(text, summary)
}

func (f *fakeInterpreter) Chat(_ context.Context, text, summary string, history []ai.ChatMessage) ai.Result {
	f.mu.Lock()
	f.chatCalls++
	f.lastChat = text
	f.chatHist = append([]ai.ChatMessage(nil), history...)
	chatFn := f.chatFn
	f.mu.Unlock()
	if chatFn != nil {
		return chatFn(text, summary, history)
	}
	return ai.Result{SchemaVersion: 1, Status: ai.StatusOK, Reply: "chat: " + text}
}

func (f *fakeInterpreter) callCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

type aiTestServer struct {
	srv      *Server
	store    *storage.Store
	settings *settings.Service
	fake     *fakeInterpreter
	url      string
}

func newAITestServer(t *testing.T, fn func(text, summary string) (ai.Commands, error), cfg ai.ServiceConfig, onlineAI bool) *aiTestServer {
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
	if onlineAI {
		raw := json.RawMessage(`true`)
		if _, err := settingsService.Update(map[string]json.RawMessage{"onlineAI": raw}); err != nil {
			t.Fatalf("enable onlineAI: %v", err)
		}
	}
	fake := &fakeInterpreter{fn: fn}
	service := ai.NewService(fake, cfg, store, logging.Discard())
	srv, err := New(Config{
		Token:        testToken,
		Origins:      []string{testOrigin},
		Version:      "test",
		Logger:       logging.Discard(),
		PingInterval: time.Minute,
		Storage:      store,
		Settings:     settingsService,
		AI:           service,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return &aiTestServer{
		srv:      srv,
		store:    store,
		settings: settingsService,
		fake:     fake,
		url:      "ws" + ts.URL[4:] + "/ws",
	}
}

func readInitialStatus(t *testing.T, conn *websocket.Conn, ctx context.Context) schema.StatusData {
	t.Helper()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read initial status: %v", err)
	}
	var event schema.ServerEvent
	if err := json.Unmarshal(data, &event); err != nil {
		t.Fatalf("decode status event: %v", err)
	}
	if event.Event != "status" {
		t.Fatalf("first event = %q, want status", event.Event)
	}
	raw, _ := json.Marshal(event.Data)
	var status schema.StatusData
	if err := json.Unmarshal(raw, &status); err != nil {
		t.Fatalf("decode status data: %v", err)
	}
	return status
}

func dialAI(t *testing.T, s *aiTestServer) (context.Context, context.CancelFunc, *websocket.Conn) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	conn, _, err := dial(t, s.url+"?token="+testToken, testOrigin)
	if err != nil {
		cancel()
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() {
		_ = conn.Close(websocket.StatusNormalClosure, "")
		cancel()
	})
	return ctx, cancel, conn
}

func TestAIInterpretDisabledByDefaultAndOptIn(t *testing.T) {
	server := newAITestServer(t, func(string, string) (ai.Commands, error) {
		return ai.Commands(testAICommand), nil
	}, ai.ServiceConfig{RetryBackoff: time.Millisecond}, false)
	ctx, _, conn := dialAI(t, server)

	status := readInitialStatus(t, conn, ctx)
	if status.Online || status.AIEnabled || status.AIStatus != "disabled" {
		t.Fatalf("initial status AI fields = online:%v enabled:%v status:%q", status.Online, status.AIEnabled, status.AIStatus)
	}

	// While disabled the core short-circuits without touching the provider.
	resp := callStorage(t, conn, ctx, "ai-off-1", "ai.interpret", map[string]any{
		"text": "make it see-through", "sceneSummary": `{"objects":[]}`,
	})
	if resp.Error != nil {
		t.Fatalf("ai.interpret disabled: %+v", resp.Error)
	}
	var disabled ai.Result
	raw, _ := json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &disabled); err != nil {
		t.Fatal(err)
	}
	if disabled.Status != ai.StatusDisabled || disabled.Message != ai.MessageDisabled || disabled.Commands != nil {
		t.Fatalf("disabled result = %+v", disabled)
	}
	if server.fake.callCount() != 0 {
		t.Fatalf("provider called while online AI disabled: %d", server.fake.callCount())
	}

	// Malformed params never reach the provider.
	resp = callStorage(t, conn, ctx, "ai-bad-1", "ai.interpret", map[string]any{
		"text": "hi", "sceneSummary": `{"objects":[]}`, "extra": true,
	})
	if resp.Error == nil || resp.Error.Code != CodeInvalidParams {
		t.Fatalf("invalid params response = %+v", resp.Error)
	}
	if server.fake.callCount() != 0 {
		t.Fatalf("provider called for invalid params")
	}

	// The opt-in setting switches the status and routes the next request.
	resp = callStorage(t, conn, ctx, "settings-ai-on", "settings.set", map[string]any{"onlineAI": true})
	if resp.Error != nil {
		t.Fatalf("settings.set onlineAI: %+v", resp.Error)
	}
	if status := server.srv.statusData(); !status.Online || !status.AIEnabled || status.AIStatus != "ready" {
		t.Fatalf("status after opt-in = online:%v enabled:%v status:%q", status.Online, status.AIEnabled, status.AIStatus)
	}

	summary := `{"mode":"create","selection":["Cube"],"objectCount":1,"truncated":false,"objects":[{"name":"Cube","type":"cube","params":{"sideLength":50}}]}`
	resp = callStorage(t, conn, ctx, "ai-on-1", "ai.interpret", map[string]any{
		"text": "  turn it into glass  ", "sceneSummary": summary,
	})
	if resp.Error != nil {
		t.Fatalf("ai.interpret enabled: %+v", resp.Error)
	}
	var ok ai.Result
	raw, _ = json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &ok); err != nil {
		t.Fatal(err)
	}
	if ok.Status != ai.StatusOK || len(ok.Commands) == 0 {
		t.Fatalf("enabled result = %+v", ok)
	}
	var envelope map[string]any
	if err := json.Unmarshal(ok.Commands, &envelope); err != nil {
		t.Fatalf("commands not JSON: %v", err)
	}
	if envelope["source"] != "ai" || envelope["rawText"] != "turn it into glass" {
		t.Fatalf("normalized envelope = %#v", envelope)
	}
	if server.fake.callCount() != 1 || server.fake.lastText != "turn it into glass" || server.fake.lastSum != summary {
		t.Fatalf("provider input calls=%d text=%q sum=%q", server.fake.callCount(), server.fake.lastText, server.fake.lastSum)
	}

	// The local audit log exposes what was sent and what came back.
	resp = callStorage(t, conn, ctx, "ai-log-1", "ai.log", map[string]any{"limit": 5})
	if resp.Error != nil {
		t.Fatalf("ai.log: %+v", resp.Error)
	}
	var logResult schema.AiLogResult
	raw, _ = json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &logResult); err != nil {
		t.Fatal(err)
	}
	if len(logResult.Entries) != 1 {
		t.Fatalf("AI log entries = %d, want 1", len(logResult.Entries))
	}
	entry := logResult.Entries[0]
	if entry.Text != "turn it into glass" || entry.SceneSummary != summary || entry.Status != "ok" || entry.RawOutput != testAICommand {
		t.Fatalf("AI log entry = %+v", entry)
	}
	if entry.ID == 0 || entry.At == "" {
		t.Fatalf("AI log entry lacks id/time: %+v", entry)
	}

	resp = callStorage(t, conn, ctx, "ai-log-bad", "ai.log", map[string]any{"limit": 51})
	if resp.Error == nil || resp.Error.Code != CodeInvalidParams {
		t.Fatalf("invalid limit response = %+v", resp.Error)
	}

	// Turning it back off wins immediately and again never calls the provider.
	resp = callStorage(t, conn, ctx, "settings-ai-off", "settings.set", map[string]any{"onlineAI": false})
	if resp.Error != nil {
		t.Fatalf("settings.set offline: %+v", resp.Error)
	}
	resp = callStorage(t, conn, ctx, "ai-off-2", "ai.interpret", map[string]any{
		"text": "make it glass", "sceneSummary": `{"objects":[]}`,
	})
	var offAgain ai.Result
	raw, _ = json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &offAgain); err != nil {
		t.Fatal(err)
	}
	if offAgain.Status != ai.StatusDisabled || server.fake.callCount() != 1 {
		t.Fatalf("after disabling: result=%+v calls=%d", offAgain, server.fake.callCount())
	}
}

func TestAICircuitOpensBroadcastsOfflineAndRecoversAfterRestartOfCooldown(t *testing.T) {
	fail := true
	var mu sync.Mutex
	server := newAITestServer(t, func(string, string) (ai.Commands, error) {
		mu.Lock()
		defer mu.Unlock()
		if fail {
			return nil, &ai.TransientError{Err: errors.New("provider down")}
		}
		return ai.Commands(testAICommand), nil
	}, ai.ServiceConfig{
		RetryBackoff:    time.Millisecond,
		MaxAttempts:     1,
		MaxFailures:     1,
		CircuitCooldown: 120 * time.Millisecond,
	}, true)
	ctx, _, conn := dialAI(t, server)

	status := readInitialStatus(t, conn, ctx)
	if !status.Online || status.AIStatus != "ready" {
		t.Fatalf("initial enabled status = %+v", status)
	}

	resp := callStorage(t, conn, ctx, "ai-fail-1", "ai.interpret", map[string]any{
		"text": "complex request", "sceneSummary": `{"objects":[]}`,
	})
	if resp.Error != nil {
		t.Fatalf("ai.interpret failed transport: %+v", resp.Error)
	}
	var result ai.Result
	raw, _ := json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatal(err)
	}
	if result.Status != ai.StatusUnavailable || result.Message != ai.MessageUnavailable {
		t.Fatalf("failed result = %+v", result)
	}

	// The handler broadcasts status after the call so the top bar flips to
	// offline without any extra request.
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read status broadcast: %v", err)
	}
	var event schema.ServerEvent
	if err := json.Unmarshal(data, &event); err != nil {
		t.Fatal(err)
	}
	if event.Event != "status" {
		t.Fatalf("event = %q, want status", event.Event)
	}
	raw, _ = json.Marshal(event.Data)
	var broadcast schema.StatusData
	if err := json.Unmarshal(raw, &broadcast); err != nil {
		t.Fatal(err)
	}
	if broadcast.Online || !broadcast.AIEnabled || broadcast.AIStatus != "offline" {
		t.Fatalf("broadcast status = online:%v enabled:%v status:%q", broadcast.Online, broadcast.AIEnabled, broadcast.AIStatus)
	}

	// The open breaker skips the provider entirely.
	resp = callStorage(t, conn, ctx, "ai-fail-2", "ai.interpret", map[string]any{
		"text": "another request", "sceneSummary": `{"objects":[]}`,
	})
	if resp.Error != nil {
		t.Fatalf("open-circuit response error: %+v", resp.Error)
	}
	if calls := server.fake.callCount(); calls != 1 {
		t.Fatalf("provider calls while breaker open = %d, want 1", calls)
	}

	// Audit rows record the actual failed attempt, not the skipped ones.
	resp = callStorage(t, conn, ctx, "ai-log-fail", "ai.log", map[string]any{"limit": 10})
	var logResult schema.AiLogResult
	raw, _ = json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &logResult); err != nil {
		t.Fatal(err)
	}
	if len(logResult.Entries) != 1 || logResult.Entries[0].Status != "unavailable" || logResult.Entries[0].Message != ai.MessageUnavailable {
		t.Fatalf("audit after failure = %+v", logResult.Entries)
	}

	// After cooldown the next call probes the provider and succeeds.
	mu.Lock()
	fail = false
	mu.Unlock()
	time.Sleep(160 * time.Millisecond)
	resp = callStorage(t, conn, ctx, "ai-recover", "ai.interpret", map[string]any{
		"text": "recover request", "sceneSummary": `{"objects":[]}`,
	})
	raw, _ = json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatal(err)
	}
	if result.Status != ai.StatusOK {
		t.Fatalf("post-cooldown result = %+v", result)
	}
	if status := server.srv.statusData(); !status.Online || status.AIStatus != "ready" {
		t.Fatalf("status after recovery = %+v", status)
	}
}

func TestAIStatusReportsOfflineWhenEnabledButUnconfigured(t *testing.T) {
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	settingsService, err := settings.New(store)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := settingsService.Update(map[string]json.RawMessage{"onlineAI": json.RawMessage(`true`)}); err != nil {
		t.Fatal(err)
	}
	// A nil interpreter models a missing key/model; no network call is possible.
	service := ai.NewService(nil, ai.ServiceConfig{}, store, logging.Discard())
	srv, err := New(Config{
		Token:        testToken,
		Origins:      []string{testOrigin},
		Version:      "test",
		Logger:       logging.Discard(),
		PingInterval: time.Minute,
		Settings:     settingsService,
		Storage:      store,
		AI:           service,
	})
	if err != nil {
		t.Fatal(err)
	}
	status := srv.statusData()
	if status.Online || !status.AIEnabled || status.AIStatus != "offline" {
		t.Fatalf("unconfigured status = online:%v enabled:%v status:%q", status.Online, status.AIEnabled, status.AIStatus)
	}
	result := service.Interpret(context.Background(), "hello", `{"objects":[]}`)
	if result.Status != ai.StatusUnavailable {
		t.Fatalf("unconfigured result = %+v", result)
	}
}

type fakeChatAI struct {
	mu      sync.Mutex
	calls   int
	last    string
	history []ai.ChatMessage
}

func (f *fakeChatAI) Interpret(context.Context, string, string) ai.Result {
	return ai.Result{SchemaVersion: 1, Status: ai.StatusOK}
}

func (f *fakeChatAI) Chat(_ context.Context, text, _ string, history []ai.ChatMessage) ai.Result {
	f.mu.Lock()
	f.calls++
	f.last = text
	f.history = append([]ai.ChatMessage(nil), history...)
	f.mu.Unlock()
	return ai.Result{
		SchemaVersion: 1,
		Status:        ai.StatusOK,
		Reply:         "A torus is a doughnut-shaped surface.",
		Message:       "",
	}
}

func (f *fakeChatAI) Configured() bool  { return true }
func (f *fakeChatAI) CircuitOpen() bool { return false }

func newChatTestServer(t *testing.T, onlineAI bool) (*fakeChatAI, string) {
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
	if onlineAI {
		if _, err := settingsService.Update(map[string]json.RawMessage{"onlineAI": json.RawMessage(`true`)}); err != nil {
			t.Fatalf("enable onlineAI: %v", err)
		}
	}
	fake := &fakeChatAI{}
	srv, err := New(Config{
		Token:        testToken,
		Origins:      []string{testOrigin},
		Version:      "test",
		Logger:       logging.Discard(),
		PingInterval: time.Minute,
		Storage:      store,
		Settings:     settingsService,
		AI:           fake,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return fake, "ws" + ts.URL[4:] + "/ws"
}

func TestAIChatRequiresOptInAndReturnsReply(t *testing.T) {
	fake, url := newChatTestServer(t, false)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	conn, _, err := dial(t, url+"?token="+testToken, testOrigin)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close(websocket.StatusNormalClosure, "") })
	_ = readInitialStatus(t, conn, ctx)

	// Disabled: the handler short-circuits and never calls the provider.
	resp := callStorage(t, conn, ctx, "chat-off-1", "ai.chat", map[string]any{
		"text": "what is a torus?", "sceneSummary": `{"objects":[]}`,
	})
	if resp.Error != nil {
		t.Fatalf("ai.chat disabled: %+v", resp.Error)
	}
	var disabled ai.Result
	raw, _ := json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &disabled); err != nil {
		t.Fatal(err)
	}
	if disabled.Status != ai.StatusDisabled || disabled.Message != ai.MessageChatDisabled || disabled.Reply != "" {
		t.Fatalf("disabled chat = %+v", disabled)
	}
	fake.mu.Lock()
	calls := fake.calls
	fake.mu.Unlock()
	if calls != 0 {
		t.Fatalf("chat provider called while disabled: %d", calls)
	}

	// History is bounded before it can leave the machine.
	tooMuch := make([]map[string]any, 13)
	for i := range tooMuch {
		tooMuch[i] = map[string]any{"role": "user", "text": "hello"}
	}
	resp = callStorage(t, conn, ctx, "chat-bad-history", "ai.chat", map[string]any{
		"text": "hello", "sceneSummary": `{"objects":[]}`, "history": tooMuch,
	})
	if resp.Error == nil || resp.Error.Code != CodeInvalidParams {
		t.Fatalf("invalid history response = %+v", resp.Error)
	}

	resp = callStorage(t, conn, ctx, "settings-chat-on", "settings.set", map[string]any{"onlineAI": true})
	if resp.Error != nil {
		t.Fatalf("settings.set onlineAI: %+v", resp.Error)
	}

	resp = callStorage(t, conn, ctx, "chat-on-1", "ai.chat", map[string]any{
		"text":         "what is a torus?",
		"sceneSummary": `{"objects":[]}`,
		"history": []map[string]any{
			{"role": "user", "text": "hi"},
			{"role": "assistant", "text": "Hello!"},
		},
	})
	if resp.Error != nil {
		t.Fatalf("ai.chat enabled: %+v", resp.Error)
	}
	var result ai.Result
	raw, _ = json.Marshal(resp.Result)
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatal(err)
	}
	if result.Status != ai.StatusOK || result.Reply != "A torus is a doughnut-shaped surface." {
		t.Fatalf("chat result = %+v", result)
	}
	fake.mu.Lock()
	calls = fake.calls
	last := fake.last
	history := append([]ai.ChatMessage(nil), fake.history...)
	fake.mu.Unlock()
	if calls != 1 || last != "what is a torus?" || len(history) != 2 || history[1].Role != "assistant" {
		t.Fatalf("provider chat calls=%d text=%q history=%+v", calls, last, history)
	}
}
