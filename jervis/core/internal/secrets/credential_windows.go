//go:build windows

package secrets

import (
	"encoding/binary"
	"fmt"
	"runtime"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	credTypeGeneric                = 1
	credPersistLocalMachine        = 2
	errorNotFound           uint32 = 1168
)

var (
	advapi32       = windows.NewLazySystemDLL("advapi32.dll")
	procCredReadW  = advapi32.NewProc("CredReadW")
	procCredWriteW = advapi32.NewProc("CredWriteW")
	procCredDelete = advapi32.NewProc("CredDeleteW")
	procCredFree   = advapi32.NewProc("CredFree")
)

// credential mirrors CREDENTIALW from wincred.h.
type credential struct {
	Flags              uint32
	Type               uint32
	TargetName         *uint16
	Comment            *uint16
	LastWritten        windows.Filetime
	CredentialBlobSize uint32
	CredentialBlob     *byte
	Persist            uint32
	AttributeCount     uint32
	Attributes         uintptr
	TargetAlias        *uint16
	UserName           *uint16
}

// CredentialStore stores API keys in Windows Credential Manager as generic
// credentials. The secret is never written to a file or SQLite.
type CredentialStore struct{}

// NewCredentialStore returns the Windows Credential Manager store.
func NewCredentialStore() Store {
	return CredentialStore{}
}

// Get reads a secret from Credential Manager.
func (CredentialStore) Get(target string) (string, error) {
	if target == "" {
		return "", ErrNotFound
	}
	targetPtr, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return "", ErrNotFound
	}
	var found *credential
	result, _, callErr := procCredReadW.Call(
		uintptr(unsafe.Pointer(targetPtr)),
		uintptr(credTypeGeneric),
		0,
		uintptr(unsafe.Pointer(&found)),
	)
	if result == 0 {
		if errno, ok := callErr.(windows.Errno); ok && uint32(errno) == errorNotFound {
			return "", ErrNotFound
		}
		return "", fmt.Errorf("%w: %v", ErrUnavailable, callErr)
	}
	if found == nil {
		return "", ErrNotFound
	}
	defer procCredFree.Call(uintptr(unsafe.Pointer(found)))
	if found.CredentialBlob == nil || found.CredentialBlobSize == 0 {
		return "", nil
	}
	blob := unsafe.Slice(found.CredentialBlob, int(found.CredentialBlobSize))
	return decodeSecret(blob), nil
}

// Set writes a secret to Credential Manager.
func (CredentialStore) Set(target, secret string) error {
	return writeCredential(target, secret)
}

// Delete removes a secret from Credential Manager. Missing entries are ignored.
func (CredentialStore) Delete(target string) error {
	if target == "" {
		return nil
	}
	targetPtr, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return nil
	}
	result, _, callErr := procCredDelete.Call(
		uintptr(unsafe.Pointer(targetPtr)),
		uintptr(credTypeGeneric),
		0,
	)
	if result == 0 {
		if errno, ok := callErr.(windows.Errno); ok && uint32(errno) == errorNotFound {
			return nil
		}
		return fmt.Errorf("%w: %v", ErrUnavailable, callErr)
	}
	return nil
}

func writeCredential(target, secret string) error {
	if target == "" {
		return fmt.Errorf("%w: target must not be empty", ErrUnavailable)
	}
	targetPtr, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return fmt.Errorf("%w: invalid target", ErrUnavailable)
	}
	userPtr, err := windows.UTF16PtrFromString("gemini")
	if err != nil {
		return fmt.Errorf("%w: invalid user", ErrUnavailable)
	}
	encoded := utf16.Encode([]rune(secret))
	blob := make([]byte, len(encoded)*2)
	for i, unit := range encoded {
		binary.LittleEndian.PutUint16(blob[i*2:], unit)
	}
	entry := credential{
		Type:               credTypeGeneric,
		TargetName:         targetPtr,
		CredentialBlobSize: uint32(len(blob)),
		Persist:            credPersistLocalMachine,
		UserName:           userPtr,
	}
	if len(blob) > 0 {
		entry.CredentialBlob = &blob[0]
	}
	result, _, callErr := procCredWriteW.Call(uintptr(unsafe.Pointer(&entry)), 0)
	runtime.KeepAlive(blob)
	runtime.KeepAlive(targetPtr)
	runtime.KeepAlive(userPtr)
	if result == 0 {
		return fmt.Errorf("%w: %v", ErrUnavailable, callErr)
	}
	return nil
}

func decodeSecret(blob []byte) string {
	// Generic credentials written by Windows tools and Jervis are UTF-16LE.
	if len(blob) >= 2 && len(blob)%2 == 0 {
		units := make([]uint16, len(blob)/2)
		for i := range units {
			units[i] = binary.LittleEndian.Uint16(blob[i*2:])
		}
		return string(utf16.Decode(units))
	}
	return string(blob)
}
