// Package schema owns the generated Go types and the runtime JSON Schema
// validators used at the IPC trust boundary.
package schema

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v5"
)

//go:embed json/*.schema.json
var schemaFiles embed.FS

const requestSchemaPath = "json/request.schema.json"

var (
	requestOnce   sync.Once
	requestSchema *jsonschema.Schema
	requestErr    error
)

// ValidateRequest checks a raw request envelope against request.schema.json.
func ValidateRequest(data []byte) error {
	requestOnce.Do(func() {
		raw, err := schemaFiles.ReadFile(requestSchemaPath)
		if err != nil {
			requestErr = err
			return
		}
		compiler := jsonschema.NewCompiler()
		if err := compiler.AddResource("request.schema.json", bytes.NewReader(raw)); err != nil {
			requestErr = err
			return
		}
		requestSchema, requestErr = compiler.Compile("request.schema.json")
	})
	if requestErr != nil {
		return requestErr
	}

	var value any
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	return requestSchema.Validate(value)
}

// ErrNotImplemented is returned by phase-1 placeholders.
var ErrNotImplemented = errors.New("not implemented in this phase")
