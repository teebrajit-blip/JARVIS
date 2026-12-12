// Package settings will own persisted user settings and assistant
// preferences (phase 2+). The schema is versioned and migrated like project
// files and the database.
package settings

import "errors"

// ErrUnknownKey means the setting is not part of the schema.
var ErrUnknownKey = errors.New("settings: unknown key")
