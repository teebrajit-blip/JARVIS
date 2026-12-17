//go:build windows

package voice

import (
	"encoding/binary"
	"os"
	"strings"
	"testing"
)

// This integration check is skipped unless a real model, native library and
// 16 kHz mono WAV sample are supplied. It exists so the dynamic Vosk bindings
// can be exercised on a machine with the optional assets without making the
// normal suite depend on them.
//
//	$env:JERVIS_VOSK_LIB   = "...\libvosk.dll"
//	$env:JERVIS_VOSK_MODEL = "...\vosk-model-small-en-us-0.15"
//	$env:JERVIS_VOSK_SAMPLE = "...\sample.wav"
//	$env:JERVIS_VOSK_GRAMMAR = "0"   # optional: unrestricted decoding
//	go test ./internal/voice -run TestVoskRecognizesSampleWAV -v
func TestVoskRecognizesSampleWAV(t *testing.T) {
	if os.Getenv("JERVIS_VOSK_LIB") == "" || os.Getenv("JERVIS_VOSK_MODEL") == "" {
		t.Skip("set JERVIS_VOSK_LIB and JERVIS_VOSK_MODEL to run the real Vosk check")
	}
	sample := strings.TrimSpace(os.Getenv("JERVIS_VOSK_SAMPLE"))
	if sample == "" {
		t.Skip("set JERVIS_VOSK_SAMPLE to a 16 kHz mono WAV utterance")
	}

	raw, err := os.ReadFile(sample)
	if err != nil {
		t.Fatal(err)
	}
	pcm, err := wavPCM16(raw)
	if err != nil {
		t.Fatal(err)
	}

	recognizer, err := newVoskRecognizer("", os.Getenv("JERVIS_VOSK_GRAMMAR") != "0")
	if err != nil {
		t.Fatalf("could not open the real recognizer: %v", err)
	}
	defer recognizer.Close()

	const samplesPerFrame = 1600 // 100 ms at 16 kHz
	final := ""
	feed := func(data []byte) {
		samples := make([]int16, len(data)/2)
		for index := range samples {
			samples[index] = int16(binary.LittleEndian.Uint16(data[index*2:]))
		}
		_, text, acceptErr := recognizer.Accept(samples)
		if acceptErr != nil {
			t.Fatalf("recognizer failed: %v", acceptErr)
		}
		if text != "" {
			final = text
		}
	}
	for offset := 0; offset < len(pcm); offset += samplesPerFrame * 2 {
		end := min(offset+samplesPerFrame*2, len(pcm))
		feed(pcm[offset:end])
	}
	// Vosk finalises an utterance after trailing silence.
	silence := make([]byte, samplesPerFrame*2*8)
	for range 8 {
		feed(silence)
	}

	lower := strings.ToLower(final)
	if !strings.Contains(lower, "create") && !strings.Contains(lower, "mobius") {
		t.Fatalf("real Vosk did not recognise the sample, got %q", final)
	}
	t.Logf("recognised: %q", final)
}

func wavPCM16(raw []byte) ([]byte, error) {
	if len(raw) < 12 || string(raw[0:4]) != "RIFF" || string(raw[8:12]) != "WAVE" {
		return nil, os.ErrInvalid
	}
	rate := 0
	channels := 0
	bits := 0
	for offset := 12; offset+8 <= len(raw); {
		id := string(raw[offset : offset+4])
		size := int(binary.LittleEndian.Uint32(raw[offset+4 : offset+8]))
		body := offset + 8
		switch id {
		case "fmt ":
			if size < 16 || body+16 > len(raw) {
				return nil, os.ErrInvalid
			}
			channels = int(binary.LittleEndian.Uint16(raw[body+2 : body+4]))
			rate = int(binary.LittleEndian.Uint32(raw[body+4 : body+8]))
			bits = int(binary.LittleEndian.Uint16(raw[body+14 : body+16]))
		case "data":
			if rate != 16000 || channels != 1 || bits != 16 {
				return nil, os.ErrInvalid
			}
			end := min(body+size, len(raw))
			return raw[body:end], nil
		}
		offset = body + size
		if size%2 == 1 {
			offset++
		}
	}
	return nil, os.ErrInvalid
}
