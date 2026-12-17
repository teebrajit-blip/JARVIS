//go:build !windows

package voice

import (
	"context"
	"fmt"
)

type unsupportedSpeaker struct{ voice string }

func (unsupportedSpeaker) Available() bool { return false }
func (s unsupportedSpeaker) Name() string  { return "unsupported platform" }
func (unsupportedSpeaker) Speak(ctx context.Context, text string) error {
	return fmt.Errorf("%w: text to speech is implemented for Windows only", ErrUnavailable)
}
func (unsupportedSpeaker) Stop() error { return nil }
