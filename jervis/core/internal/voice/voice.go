// Package voice will own microphone capture, wake word, VAD, STT and TTS
// (phase 7). Audio capture lives in Go so the wake word works while the window
// is hidden in the tray.
package voice

import "errors"

// ErrDisabled means voice input is off.
var ErrDisabled = errors.New("voice: disabled")
