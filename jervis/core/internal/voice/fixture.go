package voice

import (
	"context"
	"io"
	"strings"
	"sync"
	"time"
)

func newFixtureRecognizer(script *FixtureScript) Recognizer {
	utterances := make([]string, 0, len(script.Utterances))
	for _, line := range script.Utterances {
		if line = strings.TrimSpace(line); line != "" {
			utterances = append(utterances, line)
		}
	}
	interval := script.Interval
	if interval <= 0 {
		interval = 2 * time.Second
	}
	return &fixtureRecognizer{
		utterances: utterances,
		interval:   interval,
	}
}

type fixtureRecognizer struct {
	mu         sync.Mutex
	utterances []string
	interval   time.Duration
	index      int
	samples    int
	emitted    bool
	first      time.Time
}

func (f *fixtureRecognizer) Accept(frame []int16) (string, string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.utterances) == 0 {
		return "", "", nil
	}
	if f.first.IsZero() {
		f.first = time.Now().Add(f.interval)
	}
	elapsed := time.Since(f.first)
	// Wait for the interval between scripted utterances, then speak one.
	slot := time.Duration(f.index) * f.interval
	if elapsed < slot {
		return "", "", nil
	}
	f.samples += len(frame)
	if f.emitted {
		return "", "", nil
	}
	line := f.utterances[f.index]
	// Interim text appears quickly; the final transcript lands after about
	// 400 ms, inside the architecture's latency budget for a fixture.
	if f.samples < sampleRate*2/5 {
		words := strings.Fields(line)
		partial := words
		if len(words) > 3 {
			partial = words[:3]
		}
		return strings.Join(partial, " "), "", nil
	}
	f.emitted = true
	f.index = (f.index + 1) % len(f.utterances)
	f.samples = 0
	f.first = time.Now()
	return "", line, nil
}

func (f *fixtureRecognizer) Reset() {
	f.mu.Lock()
	f.samples = 0
	f.emitted = false
	f.mu.Unlock()
}

func (f *fixtureRecognizer) Close() {}

type fixtureCapture struct {
	closed  chan struct{}
	close   sync.Once
	frameMS int
}

func newFixtureCapture() Capture { return &fixtureCapture{} }

func (f *fixtureCapture) Open(sampleRate int) (AudioStream, error) {
	if f.closed == nil {
		f.closed = make(chan struct{})
		f.close = sync.Once{}
		f.frameMS = 30
	}
	return &fixtureStream{capture: f}, nil
}

func (f *fixtureCapture) Name() string { return "fixture" }

type fixtureStream struct {
	capture *fixtureCapture
	once    sync.Once
}

func (s *fixtureStream) Read(ctx context.Context) ([]int16, error) {
	timer := time.NewTimer(time.Duration(s.capture.frameMS) * time.Millisecond)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return nil, io.EOF
	case <-s.capture.closed:
		return nil, io.EOF
	case <-timer.C:
		return make([]int16, sampleRate*s.capture.frameMS/1000), nil
	}
}

func (s *fixtureStream) Close() error {
	s.once.Do(func() {
		s.capture.close.Do(func() {
			close(s.capture.closed)
		})
	})
	return nil
}

// silentSpeaker keeps fixture verification deterministic and silent while
// still exercising the speaking state transition and barge-in cancellation.
type silentSpeaker struct{}

func (silentSpeaker) Available() bool { return true }
func (silentSpeaker) Name() string    { return "fixture" }
func (silentSpeaker) Speak(ctx context.Context, text string) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(40 * time.Millisecond):
		return nil
	}
}
func (silentSpeaker) Stop() error { return nil }
