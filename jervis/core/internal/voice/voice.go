// Package voice owns the microphone pipeline: capture, wake word, speech to
// text and local text to speech. Audio is never persisted; the pipeline keeps
// only a short in-memory ring buffer so idle speech cannot be written or sent
// anywhere. The frontend never sees audio, only final transcripts and state.
package voice

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/jervis/jervis/core/internal/logging"
	"github.com/jervis/jervis/core/internal/schema"
	"github.com/jervis/jervis/core/internal/settings"
)

// Assistant states shared with the frontend (section 10 of the architecture).
const (
	StateIdle       = "idle"
	StateListening  = "listening"
	StateProcessing = "processing"
	StateSpeaking   = "speaking"
	StateError      = "error"
)

// Modes accepted by voice.start.
const (
	ModeWake        = "wake"
	ModePushToTalk  = "push-to-talk"
	sampleRate      = 16000
	ringCapacity    = sampleRate * 3 / 2 // 1.5 s of 16-bit mono audio
	readBufferBytes = sampleRate * 2 / 10
	followUpDefault = 10 * time.Second
)

// ErrUnavailable means the platform or the installed models cannot provide
// the requested component. Callers treat it as a missing capability, never as
// a crash.
var ErrUnavailable = errors.New("voice: unavailable")

// AudioStream is a 16 kHz mono signed 16-bit stream. Read blocks until a frame
// is ready and returns io.EOF after Close.
type AudioStream interface {
	Read(ctx context.Context) ([]int16, error)
	Close() error
}

// Capture opens a platform microphone. Implementations must return
// ErrUnavailable when no input device exists so the rest of the app keeps
// working.
type Capture interface {
	Open(sampleRate int) (AudioStream, error)
	Name() string
}

// Recognizer accepts frames and reports interim and final text. It owns any
// native model handles and is used by exactly one goroutine.
type Recognizer interface {
	Accept(frame []int16) (partial string, final string, err error)
	Reset()
	Close()
}

// Speaker speaks short replies. Speak blocks until the reply finishes or the
// context is cancelled.
type Speaker interface {
	Available() bool
	Name() string
	Speak(ctx context.Context, text string) error
	Stop() error
}

// EventKind identifies a pipeline event forwarded over IPC.
type EventKind string

const (
	EventState      EventKind = "state"
	EventWake       EventKind = "wake"
	EventTranscript EventKind = "transcript"
)

// Event carries one validated event payload.
type Event struct {
	Kind EventKind
	Data any
}

// Listener receives pipeline events. It must not block or call back into the
// service synchronously.
type Listener func(Event)

// Snapshot is the current voice status used by event:status and voice.*
// results.
type Snapshot struct {
	Active     bool   `json:"active"`
	Mode       string `json:"mode"`
	Microphone bool   `json:"microphone"`
	WakeWord   bool   `json:"wakeWord"`
	TTS        bool   `json:"tts"`
	State      string `json:"state"`
	Reason     string `json:"reason,omitempty"`
}

// FixtureScript is a deterministic verification script. It feeds real frames
// through the same orchestrator and returns scripted recognitions, so the
// whole wake -> transcript path can be exercised on machines without a
// microphone. It is never enabled in a normal build.
type FixtureScript struct {
	Utterances []string
	Interval   time.Duration
}

// Deps allows tests and fixtures to replace hardware and native adapters.
type Deps struct {
	NewCapture    func() (Capture, error)
	NewRecognizer func(modelsDir string, fixture *FixtureScript) (Recognizer, error)
	NewSpeaker    func(voice string) Speaker
	Now           func() time.Time
}

// Config configures a Service.
type Config struct {
	Settings  *settings.Service
	Logger    *logging.Logger
	ModelsDir string
	DataDir   string
	Fixture   *FixtureScript
	Deps      Deps
}

type speechRun struct {
	cancel  context.CancelFunc
	id      int
	started time.Time
}

// Service orchestrates capture, recognition, the assistant state machine and
// text to speech. All methods are safe for concurrent use.
type Service struct {
	mu      sync.Mutex
	cfg     Config
	logger  *logging.Logger
	fixture *FixtureScript
	deps    Deps

	state      string
	mode       string
	active     bool
	microphone bool
	wakeWord   bool
	reason     string

	recognizer Recognizer
	capture    Capture
	stream     AudioStream
	speaker    Speaker
	voiceName  string

	runCtx    context.Context
	runCancel context.CancelFunc
	done      chan struct{}

	speech       speechRun
	speechSeq    int
	transcript   int
	listeningSeq int

	events    map[int]Listener
	nextEvent int
}

// SpeakOptions controls optional multi-turn follow-up listening after a reply.
type SpeakOptions struct {
	FollowUp        bool
	FollowUpTimeout time.Duration
}

// New creates a service and probes local TTS availability. It never opens the
// microphone; that happens in Start so a tray start stays cheap.
func New(cfg Config) *Service {
	if cfg.Logger == nil {
		cfg.Logger = logging.Discard()
	}
	if cfg.Settings == nil {
		if service, err := settings.New(nil); err == nil {
			cfg.Settings = service
		}
	}
	if cfg.ModelsDir == "" {
		cfg.ModelsDir = defaultModelsDir()
	}
	deps := cfg.Deps
	if deps.NewCapture == nil {
		if cfg.Fixture != nil {
			deps.NewCapture = func() (Capture, error) { return newFixtureCapture(), nil }
		} else {
			deps.NewCapture = newDefaultCapture
		}
	}
	if deps.NewRecognizer == nil {
		deps.NewRecognizer = func(modelsDir string, fixture *FixtureScript) (Recognizer, error) {
			if fixture != nil {
				return newFixtureRecognizer(fixture), nil
			}
			return newVoskRecognizer(modelsDir, true)
		}
	}
	if deps.NewSpeaker == nil {
		if cfg.Fixture != nil {
			// Fixture verification must be silent and deterministic.
			deps.NewSpeaker = func(string) Speaker { return silentSpeaker{} }
		} else {
			deps.NewSpeaker = newDefaultSpeaker
		}
	}
	if deps.Now == nil {
		deps.Now = func() time.Time { return time.Now().UTC() }
	}

	voiceName := ""
	if cfg.Settings != nil {
		voiceName = cfg.Settings.Get().TTSVoice
	}
	speaker := deps.NewSpeaker(voiceName)
	s := &Service{
		cfg:       cfg,
		logger:    cfg.Logger,
		fixture:   cfg.Fixture,
		deps:      deps,
		state:     StateIdle,
		mode:      ModeWake,
		speaker:   speaker,
		voiceName: voiceName,
		events:    map[int]Listener{},
	}
	return s
}

// Subscribe registers an event listener and returns an unsubscribe function.
func (s *Service) Subscribe(listener Listener) func() {
	if listener == nil {
		return func() {}
	}
	s.mu.Lock()
	s.nextEvent++
	id := s.nextEvent
	s.events[id] = listener
	s.mu.Unlock()
	return func() {
		s.mu.Lock()
		delete(s.events, id)
		s.mu.Unlock()
	}
}

func (s *Service) emit(event Event) {
	s.mu.Lock()
	listeners := make([]Listener, 0, len(s.events))
	for _, listener := range s.events {
		listeners = append(listeners, listener)
	}
	s.mu.Unlock()
	for _, listener := range listeners {
		listener(event)
	}
}

// Snapshot returns the current capability and state snapshot.
func (s *Service) Snapshot() Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	tts := false
	if s.speaker != nil {
		tts = s.speaker.Available()
	}
	return Snapshot{
		Active:     s.active,
		Mode:       s.mode,
		Microphone: s.microphone,
		WakeWord:   s.wakeWord,
		TTS:        tts,
		State:      s.state,
		Reason:     s.reason,
	}
}

// State returns the current assistant state.
func (s *Service) State() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state
}

func (s *Service) now() string {
	return s.deps.Now().Format(time.RFC3339Nano)
}

func (s *Service) setState(next, reason string) {
	s.mu.Lock()
	previous := s.state
	if next == "" || next == previous {
		if reason != "" {
			s.reason = reason
		}
		s.mu.Unlock()
		return
	}
	s.state = next
	if previous == StateListening && next != StateListening {
		// Invalidate any pending listening/follow-up timeout.
		s.listeningSeq++
	}
	if reason != "" {
		s.reason = reason
	}
	s.mu.Unlock()

	s.logger.Debug("assistant state", "from", previous, "to", next, "reason", reason)
	s.emit(Event{Kind: EventState, Data: schema.VoiceStateData{
		State:    next,
		Previous: previous,
		Reason:   reason,
		At:       s.now(),
	}})
}

func (s *Service) setCapabilities(microphone, wakeWord bool) {
	s.mu.Lock()
	s.microphone = microphone
	s.wakeWord = wakeWord
	s.mu.Unlock()
}

// Start arms the pipeline. mode "push-to-talk" starts listening immediately;
// the default "wake" waits for the wake phrase.
func (s *Service) Start(mode string) Snapshot {
	if mode != ModePushToTalk {
		mode = ModeWake
	}
	if s.cfg.Settings != nil && !s.cfg.Settings.Get().VoiceEnabled {
		s.setUnavailable("Voice is disabled in settings.")
		return s.Snapshot()
	}

	s.mu.Lock()
	if s.active {
		s.mode = mode
		state := s.state
		if mode == ModePushToTalk && state == StateIdle {
			s.state = StateListening
		}
		s.mu.Unlock()
		if mode == ModePushToTalk {
			s.emitWake("push-to-talk", 0)
			s.setState(StateListening, "push-to-talk")
		}
		return s.Snapshot()
	}
	if s.recognizer == nil {
		recognizer, err := s.deps.NewRecognizer(s.cfg.ModelsDir, s.fixture)
		if err != nil {
			s.mu.Unlock()
			s.logger.Warn("speech recognition unavailable", "err", err)
			s.setUnavailable(speechReason(err))
			s.setState(StateIdle, s.reason)
			return s.Snapshot()
		}
		s.recognizer = recognizer
	}
	if s.capture == nil {
		capture, err := s.deps.NewCapture()
		if err != nil {
			s.mu.Unlock()
			s.logger.Warn("microphone unavailable", "err", err)
			s.setUnavailable("No microphone is available.")
			s.setState(StateIdle, s.reason)
			return s.Snapshot()
		}
		s.capture = capture
	}
	stream, err := s.capture.Open(sampleRate)
	if err != nil {
		s.mu.Unlock()
		s.logger.Warn("could not open the microphone", "err", err)
		s.setUnavailable("The microphone could not be opened.")
		s.setState(StateIdle, s.reason)
		return s.Snapshot()
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	s.stream = stream
	s.active = true
	s.microphone = true
	s.wakeWord = true
	s.mode = mode
	s.reason = ""
	s.runCtx = ctx
	s.runCancel = cancel
	s.done = done
	if mode == ModePushToTalk {
		s.state = StateListening
	} else {
		s.state = StateIdle
	}
	recognizer := s.recognizer
	capture := s.capture
	s.mu.Unlock()

	s.logger.Info("voice pipeline started", "mode", mode, "models", s.cfg.ModelsDir)
	if mode == ModePushToTalk {
		s.emitWake("push-to-talk", 0)
		s.emitState(StateIdle, StateListening, "push-to-talk")
	}
	go s.loop(ctx, capture, stream, recognizer, done)
	return s.Snapshot()
}

func (s *Service) setUnavailable(reason string) {
	s.mu.Lock()
	s.microphone = false
	s.wakeWord = false
	s.reason = reason
	s.mu.Unlock()
}

func speechReason(err error) string {
	if errors.Is(err, ErrUnavailable) {
		return "Speech recognition models are not installed. Add them under models/ to use voice commands."
	}
	if err != nil && strings.Contains(strings.ToLower(err.Error()), "model") {
		return "Speech recognition models are not installed. Add them under models/ to use voice commands."
	}
	return "Speech recognition is unavailable."
}

// Stop closes the microphone and resets to idle. It is safe to call when the
// pipeline is already stopped.
func (s *Service) Stop() Snapshot {
	s.mu.Lock()
	cancel := s.runCancel
	stream := s.stream
	done := s.done
	s.active = false
	s.microphone = false
	s.wakeWord = false
	s.stream = nil
	s.runCancel = nil
	s.runCtx = nil
	s.done = nil
	if s.speech.cancel != nil {
		s.speech.cancel()
	}
	s.speechSeq++
	s.listeningSeq++
	speech := s.speech
	s.speech = speechRun{}
	s.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if stream != nil {
		_ = stream.Close()
	}
	if done != nil {
		select {
		case <-done:
		case <-time.After(2 * time.Second):
		}
	}
	if speech.cancel != nil {
		_ = s.stopSpeaker()
	}
	s.setState(StateIdle, "voice stopped")
	return s.Snapshot()
}

// Speak synthesises a short local reply. It replaces any speech already in
// progress and returns immediately.
func (s *Service) Speak(text string) Snapshot {
	return s.SpeakWithOptions(text, SpeakOptions{})
}

// SpeakWithOptions synthesises a short reply and, when FollowUp is true and the
// pipeline is active, listens for another utterance without requiring the wake
// phrase again. FollowUpTimeout defaults to 10 seconds (capped at 30).
func (s *Service) SpeakWithOptions(text string, options SpeakOptions) Snapshot {
	text = strings.TrimSpace(text)
	if text == "" {
		return s.Snapshot()
	}
	if len([]rune(text)) > 600 {
		text = string([]rune(text)[:600])
	}
	if options.FollowUpTimeout <= 0 {
		options.FollowUpTimeout = followUpDefault
	}
	if options.FollowUpTimeout > 30*time.Second {
		options.FollowUpTimeout = 30 * time.Second
	}
	if s.cfg.Settings != nil && !s.cfg.Settings.Get().TTSEnabled {
		s.logger.Debug("speech skipped: tts disabled")
		s.finishReply(options, "no spoken reply")
		return s.Snapshot()
	}

	s.mu.Lock()
	if s.speaker == nil || !s.speaker.Available() {
		s.mu.Unlock()
		s.logger.Warn("speech synthesis unavailable")
		s.finishReply(options, "no spoken reply")
		return s.Snapshot()
	}
	if s.speech.cancel != nil {
		s.speech.cancel()
	}
	s.speechSeq++
	id := s.speechSeq
	ctx, cancel := context.WithCancel(context.Background())
	s.speech = speechRun{cancel: cancel, id: id, started: s.deps.Now()}
	previous := s.state
	s.state = StateSpeaking
	voiceName := s.voiceName
	if s.cfg.Settings != nil {
		current := s.cfg.Settings.Get().TTSVoice
		if current != voiceName {
			// Voice selection changed; recreate the adapter next time.
			s.speaker = s.deps.NewSpeaker(current)
			s.voiceName = current
		}
	}
	speaker := s.speaker
	s.mu.Unlock()

	if previous != StateSpeaking {
		s.emitState(previous, StateSpeaking, "assistant reply")
	}
	go func() {
		err := speaker.Speak(ctx, text)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			s.logger.Warn("speech failed", "err", err)
		}
		s.mu.Lock()
		current := s.speech.id == id
		if current {
			s.speech = speechRun{}
		}
		state := s.state
		s.mu.Unlock()
		if !current {
			return
		}
		if state == StateSpeaking {
			s.finishReply(options, "reply finished")
		}
	}()
	return s.Snapshot()
}

// finishReply either starts follow-up listening (while the pipeline is active)
// or returns a finished reply to idle. A missing TTS adapter behaves the same
// way, so a voice chat can continue even with spoken replies disabled.
func (s *Service) finishReply(options SpeakOptions, idleReason string) {
	s.mu.Lock()
	active := s.active && s.runCtx != nil
	state := s.state
	s.mu.Unlock()

	if options.FollowUp && active && state != StateError {
		s.setState(StateListening, "follow-up")
		s.scheduleListeningTimeoutAfter(options.FollowUpTimeout, "follow-up timed out")
		return
	}
	if state == StateProcessing || state == StateSpeaking {
		s.setState(StateIdle, idleReason)
	}
}

// finishProcessing returns to idle when a reply cannot be spoken.
func (s *Service) finishProcessing() {
	s.mu.Lock()
	state := s.state
	s.mu.Unlock()
	if state == StateProcessing {
		s.setState(StateIdle, "no spoken reply")
	}
}

// Interrupt stops any speech or listening turn and returns to idle while
// keeping the microphone pipeline active for the wake word or hotkey. It
// changes push-to-talk sessions back to wake mode so the next frame does not
// immediately start listening again.
func (s *Service) Interrupt() Snapshot {
	s.stopSpeech()
	s.mu.Lock()
	s.mode = ModeWake
	s.listeningSeq++
	state := s.state
	s.mu.Unlock()
	if state != StateError {
		s.setState(StateIdle, "interrupted")
	}
	return s.Snapshot()
}

// BargeIn stops speech and returns to listening. The shell may call this from
// a wake event; the pipeline also does it on user voice.
func (s *Service) BargeIn(source, reason string) {
	s.stopSpeech()
	s.emitWake(source, 0)
	s.setState(StateListening, reason)
}

func (s *Service) stopSpeech() {
	s.mu.Lock()
	cancel := s.speech.cancel
	s.speech = speechRun{}
	s.speechSeq++
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	_ = s.stopSpeaker()
}

func (s *Service) stopSpeaker() error {
	s.mu.Lock()
	speaker := s.speaker
	s.mu.Unlock()
	if speaker == nil {
		return nil
	}
	return speaker.Stop()
}

// Close stops the pipeline and drops listeners.
func (s *Service) Close() {
	s.Stop()
	s.mu.Lock()
	s.events = map[int]Listener{}
	s.mu.Unlock()
	if s.speaker != nil {
		_ = s.speaker.Stop()
	}
}

// Reload applies persisted settings. Turning voice off stops the microphone;
// turning it on arms the wake word again. TTS settings apply to the next
// reply.
func (s *Service) Reload(next schema.VoiceSettings) {
	s.mu.Lock()
	active := s.active
	s.mu.Unlock()

	if !next.VoiceEnabled {
		if active {
			s.Stop()
		}
		return
	}
	if !active {
		s.Start(ModeWake)
		return
	}
	s.mu.Lock()
	if next.TTSVoice != s.voiceName {
		s.speaker = s.deps.NewSpeaker(next.TTSVoice)
		s.voiceName = next.TTSVoice
	}
	s.mu.Unlock()
}

func (s *Service) loop(ctx context.Context, capture Capture, stream AudioStream, recognizer Recognizer, done chan struct{}) {
	defer close(done)
	defer func() {
		recognizer.Close()
		s.mu.Lock()
		if s.recognizer == recognizer {
			s.recognizer = nil
		}
		if s.capture == capture {
			// Fixture captures own a closed channel and cannot be reopened;
			// the platform capture is recreated cheaply on the next Start.
			s.capture = nil
		}
		s.mu.Unlock()
	}()
	defer stream.Close()
	defer s.setState(StateIdle, "voice pipeline stopped")

	ring := NewRing(ringCapacity)
	energy := &energyGate{}
	for {
		frame, err := stream.Read(ctx)
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, io.EOF) {
				return
			}
			s.logger.Warn("microphone read failed", "err", err)
			s.mu.Lock()
			s.reason = "Microphone input stopped."
			s.mu.Unlock()
			s.setState(StateError, "microphone input stopped")
			return
		}
		if len(frame) == 0 {
			continue
		}
		ring.Write(frame)
		if err := s.processFrame(ctx, recognizer, frame, energy); err != nil {
			s.logger.Warn("voice pipeline error", "err", err)
			s.setState(StateError, "voice pipeline error")
			return
		}
	}
}

func (s *Service) processFrame(ctx context.Context, recognizer Recognizer, frame []int16, energy *energyGate) error {
	s.mu.Lock()
	state := s.state
	mode := s.mode
	s.mu.Unlock()

	settingsValue := schema.VoiceSettings{}
	hasSettings := s.cfg.Settings != nil
	if hasSettings {
		settingsValue = s.cfg.Settings.Get()
	}
	wakePhrase := settingsValue.WakePhrase
	if wakePhrase == "" {
		wakePhrase = "Hey Jervis"
	}
	wakeEnabled := !hasSettings || settingsValue.WakeWordEnabled

	switch state {
	case StateIdle:
		if !wakeEnabled {
			_, _, _ = recognizer.Accept(frame)
			return nil
		}
		partial, final, err := recognizer.Accept(frame)
		if err != nil {
			return err
		}
		if final != "" && containsWakePhrase(final, wakePhrase) {
			// A whole phrase in one shot: "Hey Jervis, create a Möbius band".
			s.emitWake("wake-word", 0.9)
			s.setState(StateListening, "wake word")
			recognizer.Reset()
			s.handleTranscript(ctx, final, 0)
			return nil
		}
		if containsWakePhrase(partial, wakePhrase) || containsWakePhrase(final, wakePhrase) {
			s.emitWake("wake-word", 0.9)
			s.setState(StateListening, "wake word")
			s.scheduleListeningTimeout()
		}
		if final != "" {
			recognizer.Reset()
		}

	case StateListening:
		partial, final, err := recognizer.Accept(frame)
		if err != nil {
			return err
		}
		_ = partial
		if final != "" {
			recognizer.Reset()
			s.handleTranscript(ctx, final, 0)
		}

	case StateProcessing:
		partial, final, err := recognizer.Accept(frame)
		if err != nil {
			return err
		}
		if final != "" && containsWakePhrase(final, wakePhrase) {
			s.emitWake("wake-word", 0.9)
			s.setState(StateListening, "wake word")
			recognizer.Reset()
			s.handleTranscript(ctx, final, 0)
			return nil
		}
		if containsWakePhrase(partial, wakePhrase) {
			s.emitWake("wake-word", 0.9)
			s.setState(StateListening, "wake word")
			s.scheduleListeningTimeout()
		}
		if final != "" {
			recognizer.Reset()
		}

	case StateSpeaking:
		// Barge-in: either the wake phrase or sustained user voice stops TTS.
		partial, final, err := recognizer.Accept(frame)
		if err != nil {
			return err
		}
		if containsWakePhrase(partial, wakePhrase) || containsWakePhrase(final, wakePhrase) {
			recognizer.Reset()
			s.BargeIn("wake-word", "wake word interrupted speech")
			return nil
		}
		s.mu.Lock()
		speechStarted := s.speech.started
		s.mu.Unlock()
		if !speechStarted.IsZero() && s.deps.Now().Sub(speechStarted) > 500*time.Millisecond && energy.userVoice(frame) {
			recognizer.Reset()
			s.BargeIn("barge-in", "user voice interrupted speech")
			return nil
		}
		if final != "" {
			recognizer.Reset()
		}

	case StateError:
		// Stay stopped until the user restarts voice.
		return nil
	}

	if mode == ModePushToTalk && state == StateIdle {
		s.setState(StateListening, "push-to-talk")
		s.emitWake("push-to-talk", 0)
		s.scheduleListeningTimeout()
	}
	return nil
}

func (s *Service) handleTranscript(ctx context.Context, text string, confidence float64) {
	clean := strings.TrimSpace(text)
	if clean == "" {
		return
	}
	if containsWakePhrase(clean, s.wakePhrase()) && isWakeOnly(clean, s.wakePhrase()) {
		s.setState(StateListening, "wake word only")
		s.scheduleListeningTimeout()
		return
	}
	s.mu.Lock()
	s.transcript++
	id := fmt.Sprintf("tr-%d-%d", s.transcript, time.Now().UnixNano())
	previous := s.state
	s.state = StateProcessing
	s.mu.Unlock()

	if s.cfg.Settings != nil && s.cfg.Settings.Get().DebugLogTranscripts {
		s.logger.Debug("transcript", "text", clean)
	} else {
		// Privacy default: log the event, never the spoken words.
		s.logger.Debug("transcript received", "chars", len([]rune(clean)))
	}
	s.emit(Event{Kind: EventTranscript, Data: schema.TranscriptEventData{
		ID:         id,
		Text:       clean,
		Final:      true,
		Confidence: confidence,
		Source:     transcriptSource(s.fixture),
		At:         s.now(),
	}})
	s.emitState(previous, StateProcessing, "transcript ready")
	s.scheduleProcessingTimeout(ctx)
	_ = ctx
}

func transcriptSource(fixture *FixtureScript) string {
	if fixture != nil {
		return "fixture"
	}
	return "voice"
}

func (s *Service) wakePhrase() string {
	if s.cfg.Settings == nil {
		return "Hey Jervis"
	}
	phrase := strings.TrimSpace(s.cfg.Settings.Get().WakePhrase)
	if phrase == "" {
		return "Hey Jervis"
	}
	return phrase
}

func (s *Service) scheduleListeningTimeout() {
	s.scheduleListeningTimeoutAfter(8*time.Second, "listening timed out")
}

// scheduleListeningTimeoutAfter arms a one-shot timer for the current
// listening turn. Every call takes a new sequence token, so a follow-up timer
// cannot end a later turn and an interrupt or stop invalidates it.
func (s *Service) scheduleListeningTimeoutAfter(timeout time.Duration, reason string) {
	if timeout <= 0 {
		timeout = 8 * time.Second
	}
	ctx := s.runCtx
	if ctx == nil {
		return
	}
	s.mu.Lock()
	s.listeningSeq++
	seq := s.listeningSeq
	s.mu.Unlock()
	go func() {
		timer := time.NewTimer(timeout)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		s.mu.Lock()
		stale := s.listeningSeq != seq
		state := s.state
		s.mu.Unlock()
		if stale || state != StateListening {
			return
		}
		s.setState(StateIdle, reason)
	}()
}

func (s *Service) scheduleProcessingTimeout(ctx context.Context) {
	go func() {
		select {
		case <-ctx.Done():
			return
		case <-time.After(3 * time.Second):
		}
		s.mu.Lock()
		state := s.state
		s.mu.Unlock()
		if state == StateProcessing {
			s.setState(StateIdle, "command finished without a reply")
		}
	}()
}

func (s *Service) emitWake(source string, confidence float64) {
	s.emit(Event{Kind: EventWake, Data: schema.WakeEventData{
		Source:     source,
		Confidence: confidence,
		At:         s.now(),
	}})
}

func (s *Service) emitState(previous, next, reason string) {
	if previous == next {
		return
	}
	s.emit(Event{Kind: EventState, Data: schema.VoiceStateData{
		State:    next,
		Previous: previous,
		Reason:   reason,
		At:       s.now(),
	}})
}

// containsWakePhrase tolerates STT spelling variants ("Jarvis"/"Jervis"),
// punctuation and an optional greeting.
func containsWakePhrase(text, phrase string) bool {
	normalized := normalizeWords(text)
	if normalized == "" {
		return false
	}
	phrase = normalizeWords(phrase)
	if phrase != "" && strings.Contains(" "+normalized+" ", " "+phrase+" ") {
		return true
	}
	if strings.Contains(normalized, "jervis") || strings.Contains(normalized, "jarvis") {
		return true
	}
	return false
}

func isWakeOnly(text, phrase string) bool {
	normalized := normalizeWords(text)
	if normalized == "" {
		return false
	}
	phrase = normalizeWords(phrase)
	trimmed := strings.TrimSpace(strings.NewReplacer(
		"hey", " ", "hi", " ", "okay", " ", "ok", " ", "hello", " ",
		"jervis", " ", "jarvis", " ", "please", " ",
	).Replace(normalized))
	if phrase != "" {
		trimmed = strings.TrimSpace(strings.ReplaceAll(normalized, phrase, " "))
	}
	return trimmed == ""
}

func normalizeWords(text string) string {
	var builder strings.Builder
	for _, r := range strings.ToLower(text) {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			builder.WriteRune(r)
		default:
			builder.WriteByte(' ')
		}
	}
	return strings.Join(strings.Fields(builder.String()), " ")
}

type energyGate struct {
	above int
}

// userVoice detects sustained speech energy. It intentionally ignores short
// clicks and the very start of TTS output to avoid stopping on the first
// syllable of the assistant's own voice.
func (e *energyGate) userVoice(frame []int16) bool {
	if len(frame) == 0 {
		return false
	}
	var sum float64
	for _, sample := range frame {
		value := float64(sample) / 32768
		sum += value * value
	}
	rms := math.Sqrt(sum / float64(len(frame)))
	if rms > 0.06 {
		e.above++
	} else if e.above > 0 {
		e.above--
	}
	return e.above >= 3
}

// defaultModelsDir looks next to the executable, then the repository models
// folder, then the user data directory.
func defaultModelsDir() string {
	if custom := strings.TrimSpace(os.Getenv("JERVIS_MODELS_DIR")); custom != "" {
		return custom
	}
	candidates := []string{}
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "models"))
	}
	if cwd, err := os.Getwd(); err == nil {
		candidates = append(candidates, filepath.Join(cwd, "models"), filepath.Join(cwd, "..", "models"))
	}
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		base = os.Getenv("APPDATA")
	}
	if base != "" {
		candidates = append(candidates, filepath.Join(base, "Jervis", "models"))
	}
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
	}
	if len(candidates) > 0 {
		return candidates[0]
	}
	return "models"
}

// Platform defaults live in capture_*.go and speaker_*.go.
