package voice

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jervis/jervis/core/internal/logging"
	"github.com/jervis/jervis/core/internal/schema"
	"github.com/jervis/jervis/core/internal/settings"
)

type scriptedRecognizer struct {
	mu     sync.Mutex
	script []recognized
	index  int
	resets int
	closed bool
}

type recognized struct {
	partial string
	final   string
}

func (r *scriptedRecognizer) Accept(frame []int16) (string, string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.index >= len(r.script) {
		return "", "", nil
	}
	next := r.script[r.index]
	r.index++
	return next.partial, next.final, nil
}

func (r *scriptedRecognizer) Reset() {
	r.mu.Lock()
	r.resets++
	r.mu.Unlock()
}

func (r *scriptedRecognizer) Close() {
	r.mu.Lock()
	r.closed = true
	r.mu.Unlock()
}

type fakeStream struct {
	frames chan []int16
	closed chan struct{}
	once   sync.Once
}

func newFakeStream() *fakeStream {
	return &fakeStream{frames: make(chan []int16, 8), closed: make(chan struct{})}
}

func (f *fakeStream) Read(ctx context.Context) ([]int16, error) {
	select {
	case <-ctx.Done():
		return nil, io.EOF
	case <-f.closed:
		return nil, io.EOF
	case frame := <-f.frames:
		return frame, nil
	}
}

func (f *fakeStream) Close() error {
	f.once.Do(func() { close(f.closed) })
	return nil
}

type fakeCapture struct {
	mu     sync.Mutex
	stream *fakeStream
	opened int
}

func (f *fakeCapture) Open(sampleRate int) (AudioStream, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.opened++
	f.stream = newFakeStream()
	return f.stream, nil
}

func (f *fakeCapture) Name() string { return "fake" }

func (f *fakeCapture) current() *fakeStream {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.stream
}

type fakeSpeaker struct {
	mu        sync.Mutex
	spoken    []string
	stopped   int
	delay     time.Duration
	available bool
}

func (f *fakeSpeaker) Available() bool { return f.available }
func (f *fakeSpeaker) Name() string    { return "fake" }
func (f *fakeSpeaker) Speak(ctx context.Context, text string) error {
	f.mu.Lock()
	f.spoken = append(f.spoken, text)
	delay := f.delay
	f.mu.Unlock()
	if delay <= 0 {
		delay = 20 * time.Millisecond
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(delay):
		return nil
	}
}
func (f *fakeSpeaker) Stop() error {
	f.mu.Lock()
	f.stopped++
	f.mu.Unlock()
	return nil
}
func (f *fakeSpeaker) lines() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.spoken...)
}

func newTestService(t *testing.T, script []recognized, speaker *fakeSpeaker, logger *logging.Logger, debug bool) (*Service, *fakeCapture, *scriptedRecognizer) {
	t.Helper()
	settingsService, err := settings.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	if debug {
		value := settingsService.Get()
		value.DebugLogTranscripts = true
		if _, err := settingsService.Set(value); err != nil {
			t.Fatal(err)
		}
	}
	capture := &fakeCapture{}
	recognizer := &scriptedRecognizer{script: script}
	if speaker == nil {
		speaker = &fakeSpeaker{available: true}
	}
	service := New(Config{
		Settings: settingsService,
		Logger:   logger,
		Deps: Deps{
			NewCapture: func() (Capture, error) { return capture, nil },
			NewRecognizer: func(string, *FixtureScript) (Recognizer, error) {
				return recognizer, nil
			},
			NewSpeaker: func(string) Speaker { return speaker },
		},
	})
	t.Cleanup(service.Close)
	return service, capture, recognizer
}

func collectEvents(service *Service) (<-chan Event, func()) {
	events := make(chan Event, 32)
	unsubscribe := service.Subscribe(func(event Event) {
		select {
		case events <- event:
		default:
		}
	})
	return events, unsubscribe
}

func waitEvent(t *testing.T, events <-chan Event, kind EventKind) Event {
	t.Helper()
	timeout := time.After(3 * time.Second)
	for {
		select {
		case event := <-events:
			if event.Kind == kind {
				return event
			}
		case <-timeout:
			t.Fatalf("timed out waiting for %s event", kind)
		}
	}
}

func TestVoicePipelineWakeTranscriptAndReply(t *testing.T) {
	speaker := &fakeSpeaker{available: true}
	service, capture, _ := newTestService(t, []recognized{
		{partial: "hey jervis"},
		{}, // state is now listening
		{final: "hey jervis create a mobius band"},
	}, speaker, logging.Discard(), false)
	events, unsubscribe := collectEvents(service)
	defer unsubscribe()

	snapshot := service.Start(ModeWake)
	if !snapshot.Active || !snapshot.Microphone || !snapshot.WakeWord || !snapshot.TTS {
		t.Fatalf("start snapshot = %+v", snapshot)
	}
	stream := capture.current()
	if stream == nil {
		t.Fatal("no capture stream opened")
	}
	for index := 0; index < 3; index++ {
		stream.frames <- make([]int16, sampleRate/100) // 10 ms
	}

	wake := waitEvent(t, events, EventWake)
	data, ok := wake.Data.(schema.WakeEventData)
	if !ok || data.Source != "wake-word" {
		t.Fatalf("wake = %+v", wake)
	}
	transcript := waitEvent(t, events, EventTranscript)
	payload, ok := transcript.Data.(schema.TranscriptEventData)
	if !ok || payload.Text != "hey jervis create a mobius band" || !payload.Final {
		t.Fatalf("transcript = %+v", transcript)
	}
	if service.State() != StateProcessing {
		t.Fatalf("state = %q, want processing", service.State())
	}

	snapshot = service.Speak("Created a Möbius band.")
	if snapshot.State != StateSpeaking {
		t.Fatalf("speak snapshot = %+v", snapshot)
	}
	deadline := time.Now().Add(2 * time.Second)
	for service.State() != StateIdle && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if service.State() != StateIdle {
		t.Fatalf("state = %q, want idle after speaking", service.State())
	}
	if lines := speaker.lines(); len(lines) != 1 || lines[0] != "Created a Möbius band." {
		t.Fatalf("spoken = %v", lines)
	}
}

func TestStopClosesCaptureAndRecognizer(t *testing.T) {
	service, capture, recognizer := newTestService(t, nil, nil, logging.Discard(), false)
	_ = service.Start(ModeWake)
	stream := capture.current()
	_ = service.Stop()
	if service.Snapshot().Active {
		t.Fatal("still active after stop")
	}
	select {
	case <-stream.closed:
	case <-time.After(time.Second):
		t.Fatal("capture stream was not closed")
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		recognizer.mu.Lock()
		closed := recognizer.closed
		recognizer.mu.Unlock()
		if closed {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	recognizer.mu.Lock()
	defer recognizer.mu.Unlock()
	if !recognizer.closed {
		t.Fatal("recognizer was not closed")
	}
}

func TestDebugTranscriptLoggingIsOptIn(t *testing.T) {
	var quiet bytes.Buffer
	service, capture, _ := newTestService(t, []recognized{
		{final: "hey jervis create a cube"},
	}, nil, logging.New(&quiet, "test"), false)
	events, unsubscribe := collectEvents(service)
	defer unsubscribe()
	_ = service.Start(ModeWake)
	capture.current().frames <- make([]int16, 160)
	waitEvent(t, events, EventTranscript)
	if strings.Contains(quiet.String(), "create a cube") {
		t.Fatalf("transcript leaked into logs: %s", quiet.String())
	}

	var verbose bytes.Buffer
	service2, capture2, _ := newTestService(t, []recognized{
		{final: "hey jervis create a cube"},
	}, nil, logging.New(&verbose, "test"), true)
	events2, unsubscribe2 := collectEvents(service2)
	defer unsubscribe2()
	_ = service2.Start(ModeWake)
	capture2.current().frames <- make([]int16, 160)
	waitEvent(t, events2, EventTranscript)
	if !strings.Contains(verbose.String(), "create a cube") {
		t.Fatalf("debug transcript missing from logs: %s", verbose.String())
	}
}

func TestSpeakDisabledReportsIdle(t *testing.T) {
	service, _, _ := newTestService(t, nil, nil, logging.Discard(), false)
	value := service.cfg.Settings.Get()
	value.TTSEnabled = false
	if _, err := service.cfg.Settings.Set(value); err != nil {
		t.Fatal(err)
	}
	_ = service.Start(ModeWake)
	snapshot := service.Speak("hello")
	if snapshot.State != StateIdle {
		t.Fatalf("state = %q", snapshot.State)
	}
}

func TestSettingsValidationAndValue(t *testing.T) {
	service, err := settings.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	value := service.Get()
	if value.WakePhrase != "Hey Jervis" || value.Hotkey != "Ctrl+Alt+J" {
		t.Fatalf("defaults = %+v", value)
	}
	value.WakePhrase = "Hey Jervis"
	value.Hotkey = "Ctrl+Shift+Space"
	updated, err := service.Set(value)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(updated)
	if !strings.Contains(string(raw), "Ctrl+Shift+Space") {
		t.Fatalf("raw = %s", raw)
	}
}

func TestRingKeepsOnlyRecentAudio(t *testing.T) {
	ring := NewRing(4)
	ring.Write([]int16{1, 2, 3})
	ring.Write([]int16{4, 5, 6})
	if got := ring.Snapshot(); len(got) != 4 || got[0] != 3 || got[3] != 6 {
		t.Fatalf("snapshot = %v", got)
	}
	ring.Reset()
	if got := ring.Snapshot(); len(got) != 0 {
		t.Fatalf("reset snapshot = %v", got)
	}
}

func TestRestartRearmsFixturePipeline(t *testing.T) {
	settingsService, err := settings.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	service := New(Config{
		Settings: settingsService,
		Logger:   logging.Discard(),
		Fixture: &FixtureScript{
			Utterances: []string{"hey jervis create a cube"},
			Interval:   40 * time.Millisecond,
		},
	})
	t.Cleanup(service.Close)
	events, unsubscribe := collectEvents(service)
	defer unsubscribe()

	_ = service.Start(ModeWake)
	waitEvent(t, events, EventWake)
	_ = service.Stop()
	if service.Snapshot().Active {
		t.Fatal("stop left the pipeline active")
	}

	// A second Start must open a fresh capture and recognizer: the fixture
	// capture closes its channel permanently on Stop.
	_ = service.Start(ModeWake)
	second := waitEvent(t, events, EventWake)
	if data, ok := second.Data.(schema.WakeEventData); !ok || data.Source != "wake-word" {
		t.Fatalf("second wake = %+v", second)
	}
}

func TestWakePhraseVariants(t *testing.T) {
	for _, text := range []string{
		"Hey Jervis, create a cube",
		"hey jarvis create a cube",
		"Jervis create a cube",
		"Hi Jervis",
	} {
		if !containsWakePhrase(text, "Hey Jervis") {
			t.Fatalf("%q should contain the wake phrase", text)
		}
	}
	for _, text := range []string{"create a cube", "save this creation", ""} {
		if containsWakePhrase(text, "Hey Jervis") {
			t.Fatalf("%q should not contain the wake phrase", text)
		}
	}
	if !isWakeOnly("Hey Jervis!", "Hey Jervis") {
		t.Fatal("wake-only phrase not detected")
	}
	if isWakeOnly("hey jervis create a cube", "Hey Jervis") {
		t.Fatal("command treated as wake-only")
	}
}

func TestSpeakFollowUpListensWithoutWakeWordThenTimesOut(t *testing.T) {
	speaker := &fakeSpeaker{available: true}
	service, capture, _ := newTestService(t, nil, speaker, logging.Discard(), false)
	events, unsubscribe := collectEvents(service)
	defer unsubscribe()
	_ = service.Start(ModeWake)
	if capture.current() == nil {
		t.Fatal("capture did not start")
	}

	snapshot := service.SpeakWithOptions("Sure, go ahead.", SpeakOptions{
		FollowUp:        true,
		FollowUpTimeout: 80 * time.Millisecond,
	})
	if snapshot.State != StateSpeaking {
		t.Fatalf("speak snapshot = %+v", snapshot)
	}

	deadline := time.Now().Add(2 * time.Second)
	for service.State() != StateListening && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if service.State() != StateListening {
		t.Fatalf("state = %q, want listening for a follow-up", service.State())
	}
	waitEvent(t, events, EventState)

	deadline = time.Now().Add(2 * time.Second)
	for service.State() != StateIdle && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if service.State() != StateIdle {
		t.Fatalf("state = %q, want idle after the follow-up timeout", service.State())
	}
	if lines := speaker.lines(); len(lines) != 1 || lines[0] != "Sure, go ahead." {
		t.Fatalf("spoken = %v", lines)
	}
}

func TestInterruptStopsSpeechAndKeepsPipelineActive(t *testing.T) {
	speaker := &fakeSpeaker{available: true, delay: time.Second}
	service, _, _ := newTestService(t, nil, speaker, logging.Discard(), false)
	_ = service.Start(ModeWake)
	_ = service.Speak("A long spoken answer.")
	if service.State() != StateSpeaking {
		t.Fatalf("state = %q, want speaking", service.State())
	}

	snapshot := service.Interrupt()
	if snapshot.State != StateIdle || !snapshot.Active {
		t.Fatalf("interrupt snapshot = %+v", snapshot)
	}
	speaker.mu.Lock()
	stopped := speaker.stopped
	speaker.mu.Unlock()
	if stopped == 0 {
		t.Fatal("interrupt did not stop the speaker")
	}
	if service.Snapshot().Mode != ModeWake {
		t.Fatalf("mode = %q, want wake", service.Snapshot().Mode)
	}
}

func TestInterruptCancelsPendingFollowUpTimeout(t *testing.T) {
	speaker := &fakeSpeaker{available: true, delay: 10 * time.Millisecond}
	service, _, _ := newTestService(t, nil, speaker, logging.Discard(), false)
	_ = service.Start(ModeWake)
	_ = service.SpeakWithOptions("Okay.", SpeakOptions{
		FollowUp:        true,
		FollowUpTimeout: 120 * time.Millisecond,
	})
	deadline := time.Now().Add(2 * time.Second)
	for service.State() != StateListening && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if service.State() != StateListening {
		t.Fatalf("state = %q, want listening", service.State())
	}
	_ = service.Interrupt()
	time.Sleep(200 * time.Millisecond)
	if service.State() != StateIdle {
		t.Fatalf("state = %q, want idle after interrupt", service.State())
	}
}
