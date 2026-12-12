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
	"syscall"
	"time"

	"github.com/jervis/jervis/core/internal/ipc"
	"github.com/jervis/jervis/core/internal/logging"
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

	srv, err := ipc.New(ipc.Config{
		Token:         *token,
		Origins:       origins,
		AllowNoOrigin: allowNoOrigin,
		Version:       version,
		Logger:        logger,
	})
	if err != nil {
		return err
	}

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
	encoder := json.NewEncoder(os.Stdout)
	if err := encoder.Encode(ready); err != nil {
		return err
	}
	_ = os.Stdout.Sync()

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
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		base = os.Getenv("APPDATA")
	}
	if base == "" {
		base = os.TempDir()
	}
	return filepath.Join(base, "Jervis", "logs")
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
