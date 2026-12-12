// Package ai will own the Gemini client and the Interpreter provider
// boundary (phase 8). Until then the frontend's local grammar covers every
// command, and nothing here talks to the network.
package ai

import "errors"

// ErrOffline means online AI is disabled or unreachable.
var ErrOffline = errors.New("ai: offline")
