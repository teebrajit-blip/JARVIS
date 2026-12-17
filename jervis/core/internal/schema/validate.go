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

	projectOnce   sync.Once
	projectSchema *jsonschema.Schema
	projectErr    error

	sceneOnce   sync.Once
	sceneSchema *jsonschema.Schema
	sceneErr    error
)

func compileFile(path string) (*jsonschema.Schema, error) {
	raw, err := schemaFiles.ReadFile(path)
	if err != nil {
		return nil, err
	}
	compiler := jsonschema.NewCompiler()
	if err := compiler.AddResource(path, bytes.NewReader(raw)); err != nil {
		return nil, err
	}
	return compiler.Compile(path)
}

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

// ValidateProject checks a project envelope and its scene document. The scene
// has its own schema so a malformed scene never reaches the store.
func ValidateProject(data []byte) error {
	projectOnce.Do(func() {
		projectSchema, projectErr = compileFile("json/project.schema.json")
	})
	if projectErr != nil {
		return projectErr
	}
	sceneOnce.Do(func() {
		sceneSchema, sceneErr = compileFile("json/scene.schema.json")
	})
	if sceneErr != nil {
		return sceneErr
	}

	var value any
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	if err := projectSchema.Validate(value); err != nil {
		return err
	}
	record, ok := value.(map[string]any)
	if !ok {
		return errors.New("project must be a JSON object")
	}
	scene, ok := record["scene"]
	if !ok {
		return errors.New("project is missing a scene")
	}
	return sceneSchema.Validate(scene)
}

// ErrNotImplemented is returned by phase-1 placeholders.
var ErrNotImplemented = errors.New("not implemented in this phase")
