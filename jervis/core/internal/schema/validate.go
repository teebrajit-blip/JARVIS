// Package schema owns the generated Go types and the runtime JSON Schema
// validators used at the IPC trust boundary.
package schema

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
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

	commandOnce   sync.Once
	commandSchema *jsonschema.Schema
	commandErr    error

	aiParamsOnce   sync.Once
	aiParamsSchema *jsonschema.Schema
	aiParamsErr    error

	aiChatParamsOnce   sync.Once
	aiChatParamsSchema *jsonschema.Schema
	aiChatParamsErr    error
)

func compileFile(path string) (*jsonschema.Schema, error) {
	raw, err := schemaFiles.ReadFile(path)
	if err != nil {
		return nil, err
	}
	compiler := jsonschema.NewCompiler()
	// Schemas may reference shared definitions by their absolute $id, for
	// example the command schema referencing scene $defs. Register the other
	// embedded schemas under those ids so no network loader is ever needed.
	sceneRaw, err := schemaFiles.ReadFile("json/scene.schema.json")
	if err != nil {
		return nil, err
	}
	if err := compiler.AddResource("https://jervis.local/schemas/scene/scene.schema.json", bytes.NewReader(sceneRaw)); err != nil {
		return nil, err
	}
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

// CommandSchemaJSON returns the command JSON Schema used both for validation
// and as Gemini's structured-output schema. It is bundled with the scene
// definitions it references so the JSON sent to a provider is self-contained
// and never asks the provider to fetch a jervis.local URL.
func CommandSchemaJSON() ([]byte, error) {
	commandRaw, err := schemaFiles.ReadFile("json/command.schema.json")
	if err != nil {
		return nil, err
	}
	sceneRaw, err := schemaFiles.ReadFile("json/scene.schema.json")
	if err != nil {
		return nil, err
	}
	var commandDoc, sceneDoc map[string]any
	if err := json.Unmarshal(commandRaw, &commandDoc); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(sceneRaw, &sceneDoc); err != nil {
		return nil, err
	}
	commandDefs, ok := commandDoc["$defs"].(map[string]any)
	if !ok {
		return nil, errors.New("command schema is missing $defs")
	}
	sceneDefs, ok := sceneDoc["$defs"].(map[string]any)
	if !ok {
		return nil, errors.New("scene schema is missing $defs")
	}
	const scenePrefix = "https://jervis.local/schemas/scene/scene.schema.json#/$defs/"
	var rewrite func(value any) error
	rewrite = func(value any) error {
		switch node := value.(type) {
		case map[string]any:
			if ref, ok := node["$ref"].(string); ok {
				if name, found := strings.CutPrefix(ref, scenePrefix); found {
					node["$ref"] = "#/$defs/" + name
				}
			}
			for _, child := range node {
				if err := rewrite(child); err != nil {
					return err
				}
			}
		case []any:
			for _, child := range node {
				if err := rewrite(child); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := rewrite(commandDoc); err != nil {
		return nil, err
	}
	for name, definition := range sceneDefs {
		if _, exists := commandDefs[name]; exists {
			return nil, fmt.Errorf("command and scene schemas both define %s", name)
		}
		commandDefs[name] = definition
	}
	return json.MarshalIndent(commandDoc, "", "  ")
}

// ValidateCommand checks a command envelope, including AI output, against
// command.schema.json before it may reach the Action Engine.
func ValidateCommand(data []byte) error {
	commandOnce.Do(func() {
		commandSchema, commandErr = compileFile("json/command.schema.json")
	})
	if commandErr != nil {
		return commandErr
	}
	var value any
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	return commandSchema.Validate(value)
}

// ValidateAIInterpretParams checks the ai.interpret request payload.
func ValidateAIInterpretParams(data []byte) error {
	aiParamsOnce.Do(func() {
		aiParamsSchema, aiParamsErr = compileFile("json/ai.schema.json")
	})
	if aiParamsErr != nil {
		return aiParamsErr
	}
	var value any
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	return aiParamsSchema.Validate(value)
}

// ValidateAIChatParams checks the ai.chat request payload.
func ValidateAIChatParams(data []byte) error {
	aiChatParamsOnce.Do(func() {
		aiChatParamsSchema, aiChatParamsErr = compileFile("json/ai-chat.schema.json")
	})
	if aiChatParamsErr != nil {
		return aiChatParamsErr
	}
	var value any
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	return aiChatParamsSchema.Validate(value)
}

// ErrNotImplemented is returned by phase-1 placeholders.
var ErrNotImplemented = errors.New("not implemented in this phase")
