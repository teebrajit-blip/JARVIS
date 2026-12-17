//go:build !windows

package voice

import "fmt"

type defaultCapture struct{}

func newDefaultCapture() (Capture, error) { return defaultCapture{}, nil }

func (defaultCapture) Name() string { return "unsupported platform" }

func (defaultCapture) Open(sampleRate int) (AudioStream, error) {
	return nil, fmt.Errorf("%w: microphone capture is implemented for Windows only", ErrUnavailable)
}
