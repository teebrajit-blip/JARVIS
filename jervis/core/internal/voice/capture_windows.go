//go:build windows

package voice

import (
	"context"
	"fmt"
	"io"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"
)

const (
	waveFormatPCM      = 1
	waveMapper         = 0xFFFFFFFF
	callbackNull       = 0
	whdrDone           = 0x00000001
	waveInOpenOK       = 0
	bufferMillis       = 100
	buffersPerStream   = 4
	targetSampleRate   = 16000
	fallbackSampleRate = 48000
)

var errNoMicrophone = fmt.Errorf("%w: no microphone", ErrUnavailable)

var (
	winmm                = syscall.NewLazyDLL("winmm.dll")
	procWaveInGetNumDevs = winmm.NewProc("waveInGetNumDevs")
	procWaveInOpen       = winmm.NewProc("waveInOpen")
	procWaveInClose      = winmm.NewProc("waveInClose")
	procWaveInPrepare    = winmm.NewProc("waveInPrepareHeader")
	procWaveInUnprepare  = winmm.NewProc("waveInUnprepareHeader")
	procWaveInAddBuffer  = winmm.NewProc("waveInAddBuffer")
	procWaveInStart      = winmm.NewProc("waveInStart")
	procWaveInStop       = winmm.NewProc("waveInStop")
	procWaveInReset      = winmm.NewProc("waveInReset")
)

type waveformatex struct {
	FormatTag      uint16
	Channels       uint16
	SamplesPerSec  uint32
	AvgBytesPerSec uint32
	BlockAlign     uint16
	BitsPerSample  uint16
	Size           uint16
}

type wavehdr struct {
	Data          uintptr
	BufferLength  uint32
	BytesRecorded uint32
	User          uintptr
	Flags         uint32
	Loops         uint32
	Next          uintptr
	Reserved      uintptr
}

type defaultCapture struct{}

func newDefaultCapture() (Capture, error) { return defaultCapture{}, nil }

func (defaultCapture) Name() string { return "Windows waveIn" }

func (defaultCapture) Open(sampleRate int) (AudioStream, error) {
	if sampleRate != targetSampleRate {
		return nil, fmt.Errorf("voice: capture only supports %d Hz", targetSampleRate)
	}
	if count, _, _ := procWaveInGetNumDevs.Call(); count == 0 {
		return nil, errNoMicrophone
	}
	stream, err := openWaveStream(targetSampleRate)
	if err == nil {
		return stream, nil
	}
	// Many Windows devices expose 48 kHz only; decimate by three.
	stream, fallbackErr := openWaveStream(fallbackSampleRate)
	if fallbackErr != nil {
		return nil, err
	}
	stream.resample = true
	return stream, nil
}

type waveStream struct {
	mu       sync.Mutex
	handle   uintptr
	buffers  [][]byte
	headers  []wavehdr
	rate     int
	resample bool
	closed   atomic.Bool
	close    sync.Once
}

func openWaveStream(rate int) (*waveStream, error) {
	format := waveformatex{
		FormatTag:      waveFormatPCM,
		Channels:       1,
		SamplesPerSec:  uint32(rate),
		AvgBytesPerSec: uint32(rate * 2),
		BlockAlign:     2,
		BitsPerSample:  16,
	}
	var handle uintptr
	result, _, _ := procWaveInOpen.Call(
		uintptr(unsafe.Pointer(&handle)),
		uintptr(waveMapper),
		uintptr(unsafe.Pointer(&format)),
		0,
		0,
		callbackNull,
	)
	if result != waveInOpenOK {
		return nil, fmt.Errorf("%w: waveInOpen failed with code %d", ErrUnavailable, result)
	}
	stream := &waveStream{handle: handle, rate: rate}
	bytesPerBuffer := rate * 2 * bufferMillis / 1000
	for index := 0; index < buffersPerStream; index++ {
		buffer := make([]byte, bytesPerBuffer)
		header := wavehdr{
			Data:         uintptr(unsafe.Pointer(&buffer[0])),
			BufferLength: uint32(len(buffer)),
		}
		if result, _, _ := procWaveInPrepare.Call(
			handle,
			uintptr(unsafe.Pointer(&header)),
			unsafe.Sizeof(header),
		); result != 0 {
			stream.closeNative()
			return nil, fmt.Errorf("%w: waveInPrepareHeader failed with code %d", ErrUnavailable, result)
		}
		stream.buffers = append(stream.buffers, buffer)
		stream.headers = append(stream.headers, header)
	}
	for index := range stream.headers {
		if result, _, _ := procWaveInAddBuffer.Call(
			handle,
			uintptr(unsafe.Pointer(&stream.headers[index])),
			unsafe.Sizeof(stream.headers[index]),
		); result != 0 {
			stream.closeNative()
			return nil, fmt.Errorf("%w: waveInAddBuffer failed with code %d", ErrUnavailable, result)
		}
	}
	if result, _, _ := procWaveInStart.Call(handle); result != 0 {
		stream.closeNative()
		return nil, fmt.Errorf("%w: waveInStart failed with code %d", ErrUnavailable, result)
	}
	return stream, nil
}

func (s *waveStream) Read(ctx context.Context) ([]int16, error) {
	for {
		if s.closed.Load() {
			return nil, io.EOF
		}
		s.mu.Lock()
		for index := range s.headers {
			header := &s.headers[index]
			if header.Flags&whdrDone == 0 {
				continue
			}
			length := int(header.BytesRecorded)
			if length > len(s.buffers[index]) {
				length = len(s.buffers[index])
			}
			bytes := make([]byte, length)
			copy(bytes, s.buffers[index][:length])
			// Re-arm the buffer without dropping the prepared flag.
			header.Flags &^= whdrDone
			header.BytesRecorded = 0
			if s.closed.Load() {
				s.mu.Unlock()
				return nil, io.EOF
			}
			if result, _, _ := procWaveInAddBuffer.Call(
				s.handle,
				uintptr(unsafe.Pointer(header)),
				unsafe.Sizeof(*header),
			); result != 0 && !s.closed.Load() {
				s.mu.Unlock()
				return nil, fmt.Errorf("%w: waveInAddBuffer failed with code %d", ErrUnavailable, result)
			}
			s.mu.Unlock()
			frame := pcmToInt16(bytes)
			if s.resample {
				frame = decimate(frame, s.rate/targetSampleRate)
			}
			return frame, nil
		}
		s.mu.Unlock()

		select {
		case <-ctx.Done():
			return nil, io.EOF
		case <-time.After(10 * time.Millisecond):
		}
	}
}

func (s *waveStream) Close() error {
	s.close.Do(func() {
		s.closed.Store(true)
		s.mu.Lock()
		defer s.mu.Unlock()
		s.closeNativeLocked()
	})
	return nil
}

func (s *waveStream) closeNative() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closeNativeLocked()
}

func (s *waveStream) closeNativeLocked() {
	if s.handle == 0 {
		return
	}
	_, _, _ = procWaveInReset.Call(s.handle)
	_, _, _ = procWaveInStop.Call(s.handle)
	for index := range s.headers {
		_, _, _ = procWaveInUnprepare.Call(
			s.handle,
			uintptr(unsafe.Pointer(&s.headers[index])),
			unsafe.Sizeof(s.headers[index]),
		)
	}
	_, _, _ = procWaveInClose.Call(s.handle)
	s.handle = 0
}

func pcmToInt16(data []byte) []int16 {
	samples := make([]int16, len(data)/2)
	for index := range samples {
		samples[index] = int16(uint16(data[index*2]) | uint16(data[index*2+1])<<8)
	}
	return samples
}

func decimate(samples []int16, factor int) []int16 {
	if factor <= 1 {
		return samples
	}
	out := make([]int16, 0, len(samples)/factor)
	for index := 0; index < len(samples); index += factor {
		out = append(out, samples[index])
	}
	return out
}
