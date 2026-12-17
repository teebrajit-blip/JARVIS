package secrets

import (
	"errors"
	"fmt"
	"os"
	"runtime"
	"testing"
	"time"
)

func TestMemoryStore(t *testing.T) {
	store := NewMemoryStore()
	if _, err := store.Get("missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get missing error = %v, want ErrNotFound", err)
	}
	if err := store.Set("", "secret"); err == nil {
		t.Fatal("Set with empty target should fail")
	}
	if err := store.Set("target", "s3cret"); err != nil {
		t.Fatalf("Set: %v", err)
	}
	got, err := store.Get("target")
	if err != nil || got != "s3cret" {
		t.Fatalf("Get = %q, %v", got, err)
	}
	if err := store.Delete("target"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := store.Get("target"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get after delete error = %v, want ErrNotFound", err)
	}
	if err := store.Delete("target"); err != nil {
		t.Fatalf("Delete missing should be idempotent: %v", err)
	}
}

func TestCredentialStoreWindowsRoundTrip(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows Credential Manager is only available on Windows")
	}
	store := NewCredentialStore()
	target := fmt.Sprintf("JERVIS:test:%d:%d", os.Getpid(), time.Now().UnixNano())
	t.Cleanup(func() { _ = store.Delete(target) })

	secret := "phase8-test-secret-ä-🔑"
	if err := store.Set(target, secret); err != nil {
		if errors.Is(err, ErrUnavailable) {
			t.Skipf("Credential Manager unavailable: %v", err)
		}
		t.Fatalf("Set: %v", err)
	}
	got, err := store.Get(target)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if got != secret {
		t.Fatalf("Get = %q, want round-tripped secret", got)
	}
	if err := store.Delete(target); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := store.Get(target); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get after delete error = %v, want ErrNotFound", err)
	}
	if err := store.Delete(target); err != nil {
		t.Fatalf("Delete missing should be idempotent: %v", err)
	}
}

func TestDefaultTarget(t *testing.T) {
	if DefaultTarget != "JERVIS:gemini" {
		t.Fatalf("DefaultTarget = %q", DefaultTarget)
	}
}
