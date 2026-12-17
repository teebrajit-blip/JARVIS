// Command jervis-core is the Go sidecar. It owns AI, voice, storage, secrets,
// settings and logging. In phase 1 it exposes the token-secured IPC socket and
// a ping method.
//
// On start it prints exactly one JSON line to stdout:
//
//	{"event":"ready","port":7900,"url":"ws://127.0.0.1:7900/ws","token":"…","version":"0.1.0"}
//
// The Tauri shell reads that line to hand the endpoint to the frontend.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jervis/jervis/core/internal/ai"
	"github.com/jervis/jervis/core/internal/ipc"
	"github.com/jervis/jervis/core/internal/logging"
	"github.com/jervis/jervis/core/internal/schema"
	"github.com/jervis/jervis/core/internal/secrets"
	"github.com/jervis/jervis/core/internal/settings"
	"github.com/jervis/jervis/core/internal/storage"
	"github.com/jervis/jervis/core/internal/voice"
)

const version = "0.1.0"

// defaultOrigins are the origins a packaged Tauri app uses on Windows.
var defaultOrigins = []string{
	"tauri://localhost",
	"http://tauri.localhost",
	"https://tauri.localhost",
}

type multiFlag []string

func (m *multiFlag) String() string { return strings.Join(*m, ",") }

func (m *multiFlag) Set(value string) error {
	*m = append(*m, value)
	return nil
}

// controlWriter serialises stdout control lines shared by the ready line and
// wake notifications. Only one goroutine may write at a time.
type controlWriter struct {
	mu      sync.Mutex
	encoder *json.Encoder
}

func (c *controlWriter) write(value any) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := c.encoder.Encode(value); err != nil {
		return err
	}
	_ = os.Stdout.Sync()
	return nil
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "jervis-core:", err)
		os.Exit(1)
	}
}

func run() error {
	var extraOrigins multiFlag
	port := flag.Int("port", envInt("JERVIS_CORE_PORT", 0), "loopback port; 0 picks a free port")
	token := flag.String("token", os.Getenv("JERVIS_CORE_TOKEN"), "shared secret; generated when empty")
	logDir := flag.String("log-dir", envString("JERVIS_LOG_DIR", defaultLogDir()), "directory for JSONL logs")
	dataDir := flag.String("data-dir", envString("JERVIS_DATA_DIR", defaultDataDir()), "user data directory (projects, database, exports)")
	modelsDir := flag.String("models-dir", os.Getenv("JERVIS_MODELS_DIR"), "optional model directory (wake word, Vosk, whisper)")
	fixture := flag.String("voice-fixture", os.Getenv("JERVIS_VOICE_FIXTURE"), "verification only: |-separated transcript script driven through the voice pipeline")
	geminiModel := flag.String("gemini-model", os.Getenv("JERVIS_GEMINI_MODEL"), "Gemini model id; empty keeps online AI offline")
	geminiEndpoint := flag.String("gemini-endpoint", envString("JERVIS_GEMINI_ENDPOINT", "https://generativelanguage.googleapis.com/v1beta"), "Gemini API base URL")
	geminiTemperature := flag.String("gemini-temperature", envString("JERVIS_GEMINI_TEMPERATURE", "0.2"), "Gemini sampling temperature (0..2)")
	geminiCredentialTarget := flag.String("gemini-credential-target", envString("JERVIS_GEMINI_CREDENTIAL_TARGET", secrets.DefaultTarget), "Windows Credential Manager target holding the Gemini API key")
	dev := flag.Bool("dev", false, "allow the Vite dev origins and clients without an Origin header")
	parentStdin := flag.Bool("parent-stdin", false, "exit when stdin closes (the desktop shell keeps the pipe open)")
	flag.Var(&extraOrigins, "allow-origin", "additional allowed Origin (repeatable)")
	flag.Parse()

	origins := append(append([]string{}, defaultOrigins...), extraOrigins...)
	allowNoOrigin := *dev
	if *dev {
		origins = append(origins, "http://localhost:1420", "http://127.0.0.1:1420")
	}

	logger, closeLogs, err := newLogger(*logDir)
	if err != nil {
		return err
	}
	defer closeLogs()

	if *token == "" {
		*token, err = randomToken()
		if err != nil {
			return err
		}
	}

	store, err := storage.Open(*dataDir)
	if err != nil {
		return err
	}
	defer store.Close()
	logger.Info("storage ready", "root", store.Root())

	settingsService, settingsErr := settings.New(store)
	if settingsErr != nil {
		// A corrupt preference row must not brick startup; keep the defaults
		// in memory and log the problem without the stored transcript data.
		logger.Warn("stored settings were rejected; using defaults", "err", settingsErr)
		settingsService, _ = settings.New(nil)
	}

	// Online AI is optional and off by default in settings. The provider is
	// only built when the model/endpoint are configured and the API key can be
	// read from Windows Credential Manager; no key is ever logged or persisted
	// by Jervis.
	aiInterpreter := buildAIInterpreter(
		strings.TrimSpace(*geminiModel),
		strings.TrimSpace(*geminiEndpoint),
		strings.TrimSpace(*geminiTemperature),
		strings.TrimSpace(*geminiCredentialTarget),
		logger,
	)
	aiService := ai.NewService(aiInterpreter, ai.ServiceConfig{}, store, logger)

	var fixtureScript *voice.FixtureScript
	if script := strings.TrimSpace(*fixture); script != "" {
		parts := strings.FieldsFunc(script, func(r rune) bool { return r == '|' || r == '\n' || r == ';' })
		utterances := make([]string, 0, len(parts))
		for _, part := range parts {
			if trimmed := strings.TrimSpace(part); trimmed != "" {
				utterances = append(utterances, trimmed)
			}
		}
		fixtureScript = &voice.FixtureScript{Utterances: utterances, Interval: 2 * time.Second}
		logger.Info("voice fixture enabled", "utterances", len(utterances))
	}

	voiceService := voice.New(voice.Config{
		Settings:  settingsService,
		Logger:    logger,
		ModelsDir: *modelsDir,
		Fixture:   fixtureScript,
	})
	defer voiceService.Close()

	srv, err := ipc.New(ipc.Config{
		Token:         *token,
		Origins:       origins,
		AllowNoOrigin: allowNoOrigin,
		Version:       version,
		Logger:        logger,
		Storage:       store,
		Settings:      settingsService,
		Voice:         voiceService,
		AI:            aiService,
	})
	if err != nil {
		return err
	}
	defer srv.Close()

	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *port))
	if err != nil {
		return err
	}
	actualPort := listener.Addr().(*net.TCPAddr).Port
	url := fmt.Sprintf("ws://127.0.0.1:%d/ws", actualPort)

	// The ready line is the contract with the Rust supervisor.
	ready := map[string]any{
		"event":   "ready",
		"port":    actualPort,
		"url":     url,
		"token":   *token,
		"version": version,
	}
	control := &controlWriter{encoder: json.NewEncoder(os.Stdout)}
	if err := control.write(ready); err != nil {
		return err
	}

	// Wake events also go to the shell as control lines so the Rust window can
	// be raised even when no webview is connected. Transcript text never does.
	voiceService.Subscribe(func(event voice.Event) {
		if payload, ok := event.Data.(schema.WakeEventData); ok {
			_ = control.write(map[string]any{
				"event":  "wake",
				"source": payload.Source,
				"at":     payload.At,
			})
		}
	})

	// Core owns voice startup so the wake word works while the window is
	// hidden in the tray. A missing model only disables voice.
	if settingsService.Get().VoiceEnabled {
		go voiceService.Start(voice.ModeWake)
	}

	logger.Info("core listening", "url", url, "pid", os.Getpid(), "dev", *dev)

	httpServer := &http.Server{
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// The desktop shell owns a pipe on our stdin. When it goes away — even
	// killed from Task Manager — the pipe closes and we must not linger as an
	// orphaned listener on the user's loopback interface.
	if *parentStdin {
		go func() {
			_, _ = io.Copy(io.Discard, os.Stdin)
			logger.Info("parent shell closed stdin; shutting down")
			stop()
		}()
	}

	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(shutdownCtx)
	}()

	err = httpServer.Serve(listener)
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		logger.Error("serve failed", "err", err)
		return err
	}
	logger.Info("core stopped")
	return nil
}

// buildAIInterpreter wires the optional Gemini provider from configuration.
// It never logs the API key; any missing or invalid configuration leaves
// online AI offline while every local feature keeps working.
func buildAIInterpreter(model, endpoint, temperature, credentialTarget string, logger *logging.Logger) ai.Interpreter {
	if model == "" || endpoint == "" {
		logger.Info("online AI provider not configured; set -gemini-model or JERVIS_GEMINI_MODEL")
		return nil
	}
	temp, err := strconv.ParseFloat(temperature, 64)
	if err != nil {
		logger.Warn("online AI provider disabled: invalid gemini temperature")
		return nil
	}
	key, err := secrets.NewCredentialStore().Get(credentialTarget)
	if err != nil {
		if errors.Is(err, secrets.ErrNotFound) {
			logger.Info("online AI provider offline: no Gemini key in Windows Credential Manager")
		} else {
			logger.Warn("online AI provider offline: could not read Windows Credential Manager", "err", err)
		}
		return nil
	}
	key = strings.TrimSpace(key)
	if key == "" {
		logger.Info("online AI provider offline: the stored Gemini key is empty")
		return nil
	}
	provider, err := ai.NewGemini(ai.GeminiConfig{
		Endpoint:    endpoint,
		APIKey:      key,
		Model:       model,
		Temperature: temp,
	})
	if err != nil {
		logger.Warn("online AI provider disabled: invalid Gemini configuration", "err", err)
		return nil
	}
	logger.Info("online AI provider configured", "model", model, "temperature", temp)
	return provider
}

func newLogger(dir string) (*logging.Logger, func(), error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, nil, err
	}
	name := "core-" + time.Now().Format("2006-01-02") + ".jsonl"
	file, err := os.OpenFile(filepath.Join(dir, name), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, nil, err
	}
	logger := logging.New(io.MultiWriter(file, os.Stderr), "core")
	return logger, func() { _ = file.Close() }, nil
}

func randomToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func defaultLogDir() string {
	return filepath.Join(defaultDataDir(), "logs")
}

func defaultDataDir() string {
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		base = os.Getenv("APPDATA")
	}
	if base == "" {
		base = os.TempDir()
	}
	return filepath.Join(base, "Jervis")
}

func envString(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if value := os.Getenv(key); value != "" {
		if parsed, err := strconv.Atoi(value); err == nil {
			return parsed
		}
	}
	return fallback
}
