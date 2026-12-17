//go:build windows

package voice

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"unicode/utf16"
)

// windowsSpeaker uses Windows PowerShell's System.Speech synthesizer, which
// ships with Windows and needs no downloaded voice model. Text is passed on
// stdin so it never appears in a process command line or in logs.
type windowsSpeaker struct {
	voice     string
	available bool
	mu        sync.Mutex
	cmd       *exec.Cmd
}

func newDefaultSpeaker(voice string) Speaker {
	_, err := exec.LookPath("powershell.exe")
	return &windowsSpeaker{voice: strings.TrimSpace(voice), available: err == nil}
}

func (s *windowsSpeaker) Available() bool { return s != nil && s.available }

func (s *windowsSpeaker) Name() string { return "Windows System.Speech" }

func (s *windowsSpeaker) Speak(ctx context.Context, text string) error {
	if !s.Available() {
		return fmt.Errorf("%w: powershell.exe not found", ErrUnavailable)
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return nil
	}
	script := strings.Join([]string{
		"$ErrorActionPreference = 'Stop'",
		"Add-Type -AssemblyName System.Speech",
		"$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
		s.selectVoiceScript(),
		"$text = [Console]::In.ReadToEnd()",
		"if ($text.Trim().Length -gt 0) { $s.Speak($text) }",
		"$s.Dispose()",
	}, "; ")
	encoded := encodePowerShell(script)
	command := exec.CommandContext(
		ctx,
		"powershell.exe",
		"-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
		"-EncodedCommand", encoded,
	)
	command.Stdin = strings.NewReader(text)
	// CREATE_NO_WINDOW keeps a console from flashing on every reply.
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}

	s.mu.Lock()
	s.cmd = command
	s.mu.Unlock()

	err := command.Run()

	s.mu.Lock()
	if s.cmd == command {
		s.cmd = nil
	}
	s.mu.Unlock()

	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() != 0 {
			return fmt.Errorf("voice: System.Speech exited with code %d", exit.ExitCode())
		}
		return err
	}
	return nil
}

func (s *windowsSpeaker) selectVoiceScript() string {
	if s.voice == "" {
		return "$null"
	}
	escaped := strings.ReplaceAll(s.voice, "'", "''")
	return fmt.Sprintf(
		"try { $s.SelectVoice('%s') } catch { }",
		escaped,
	)
}

func (s *windowsSpeaker) Stop() error {
	s.mu.Lock()
	command := s.cmd
	s.cmd = nil
	s.mu.Unlock()
	if command == nil || command.Process == nil {
		return nil
	}
	_ = command.Process.Kill()
	return nil
}

func encodePowerShell(script string) string {
	units := utf16.Encode([]rune(script))
	bytes := make([]byte, 0, len(units)*2)
	for _, unit := range units {
		bytes = append(bytes, byte(unit), byte(unit>>8))
	}
	return base64.StdEncoding.EncodeToString(bytes)
}
