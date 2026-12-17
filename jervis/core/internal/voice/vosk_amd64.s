//go:build windows && amd64

#include "textflag.h"

// Both helpers below reserve a 1 MiB frame. Vosk's native model loader and
// decoder (libvosk.dll, built with MinGW) use far more stack than a fresh Go
// goroutine's 8 KiB and foreign code cannot trigger Go's stack-growth checks.
// The large frame makes the prologue grow the goroutine stack first. The frame
// must stay in assembly: a large Go array is moved to the heap by the
// compiler, which would defeat the stack growth.
//
// Windows also requires the stack pointer to be 16-byte aligned at a call and
// 32 bytes of shadow space above the return address; Go's ABI does not
// guarantee that alignment, so the helpers align SP themselves. R12 is
// non-volatile in the Microsoft x64 ABI, so the callee preserves the saved SP.
// syscall.SyscallN cannot be used here: it runs foreign code on the M's small
// system stack instead of this enlarged goroutine stack.

// callVoskNewRecognizer calls vosk_recognizer_new or vosk_recognizer_new_grm.
// Both take a C float sample rate, which Go's syscall package cannot pass: it
// only fills the integer argument registers. The Microsoft x64 ABI assigns
// registers by argument position, so the second argument (rate) goes in XMM1
// and the third (grammar) in R8.
//
// func callVoskNewRecognizer(fn, model uintptr, sampleRate float32, grammar uintptr) uintptr
TEXT ·callVoskNewRecognizer(SB), $1048576-40
	MOVQ fn+0(FP), R11
	MOVQ model+8(FP), CX
	MOVSS sampleRate+16(FP), X1
	MOVQ grammar+24(FP), R8
	MOVQ SP, R12
	ANDQ $~15, SP
	CALL R11
	MOVQ R12, SP
	MOVQ AX, ret+32(FP)
	RET

// func callVoskStack(fn, a1, a2, a3 uintptr) uintptr
//
// callVoskStack is a plain syscall.SyscallN equivalent for the remaining Vosk
// entry points (model_new/free, recognizer_accept_waveform, results, reset).
TEXT ·callVoskStack(SB), $1048576-40
	MOVQ fn+0(FP), R11
	MOVQ a1+8(FP), CX
	MOVQ a2+16(FP), DX
	MOVQ a3+24(FP), R8
	MOVQ SP, R12
	ANDQ $~15, SP
	CALL R11
	MOVQ R12, SP
	MOVQ AX, ret+32(FP)
	RET
