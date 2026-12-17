//go:build !windows

package secrets

// CredentialStore is unavailable outside Windows. The core degrades to
// offline AI when credentials cannot be read.
type CredentialStore struct{}

// NewCredentialStore returns a store that always reports unavailable.
func NewCredentialStore() Store {
	return CredentialStore{}
}

// Get always reports ErrUnavailable on non-Windows platforms.
func (CredentialStore) Get(string) (string, error) {
	return "", ErrUnavailable
}

// Set always reports ErrUnavailable on non-Windows platforms.
func (CredentialStore) Set(string, string) error {
	return ErrUnavailable
}

// Delete always reports ErrUnavailable on non-Windows platforms.
func (CredentialStore) Delete(string) error {
	return ErrUnavailable
}
