package voice

import "sync"

// Ring is a fixed-size in-memory pre-roll buffer. It is the only place idle
// audio is kept and it is never flushed to disk or sent over IPC.
type Ring struct {
	mu      sync.Mutex
	samples []int16
	size    int
	write   int
	full    bool
}

// NewRing creates a ring holding capacity samples.
func NewRing(capacity int) *Ring {
	if capacity < 1 {
		capacity = 1
	}
	return &Ring{samples: make([]int16, capacity), size: capacity}
}

// Write appends a frame, overwriting the oldest samples when full.
func (r *Ring) Write(frame []int16) {
	if r == nil || len(frame) == 0 {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, sample := range frame {
		r.samples[r.write] = sample
		r.write = (r.write + 1) % r.size
		if r.write == 0 {
			r.full = true
		}
	}
}

// Len returns the number of buffered samples.
func (r *Ring) Len() int {
	if r == nil {
		return 0
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.full {
		return r.size
	}
	return r.write
}

// Snapshot copies the buffered samples oldest first.
func (r *Ring) Snapshot() []int16 {
	if r == nil {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	length := r.write
	if r.full {
		length = r.size
	}
	if length == 0 {
		return nil
	}
	out := make([]int16, 0, length)
	if r.full {
		out = append(out, r.samples[r.write:]...)
	}
	out = append(out, r.samples[:r.write]...)
	return out
}

// Reset drops all buffered audio.
func (r *Ring) Reset() {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for index := range r.samples {
		r.samples[index] = 0
	}
	r.write = 0
	r.full = false
}
