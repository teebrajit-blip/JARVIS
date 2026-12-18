package schema

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v5"
)

func TestValidateCommandAcceptsMathActionsAndRejectsExtraFields(t *testing.T) {
	valid := []string{
		`{"schemaVersion":1,"source":"ai","rawText":"create a cube","actions":[{"type":"CREATE_OBJECT","objectType":"cube"}]}`,
		`{"schemaVersion":1,"source":"text","actions":[{"type":"EXPLAIN_OBJECT","target":"$selected"}]}`,
		`{"schemaVersion":1,"source":"ai","rawText":"explain it","actions":[{"type":"EXPLAIN_OBJECT","target":"Cube","text":"A cube has six faces.","latex":["V = s^3"]}]}`,
		`{"schemaVersion":1,"source":"ai","rawText":"show formulas","actions":[{"type":"SHOW_EQUATIONS","target":"sphere","text":"Sphere formulas","latex":["V = \\frac{4}{3}\\pi r^3"]}]}`,
		`{"schemaVersion":1,"source":"ai","actions":[{"type":"CLARIFY","question":"Which cube?"}]}`,
		`{"schemaVersion":1,"source":"text","actions":[{"type":"DUPLICATE_OBJECT","target":"cube","offset":[20,0,0],"name":"Copy"}]}`,
		`{"schemaVersion":1,"source":"text","actions":[{"type":"SET_RESOLUTION","target":"sphere","resolution":{"uSegments":64}}]}`,
		`{"schemaVersion":1,"source":"text","actions":[{"type":"SET_VIEW_MODE","mode":"2d"}]}`,
		`{"schemaVersion":1,"source":"text","actions":[{"type":"SET_SECTION_PLANE","enabled":true,"axis":"x","offset":10}]}`,
		`{"schemaVersion":1,"source":"text","actions":[{"type":"MEASURE","target":"cube"}]}`,
	}
	for _, raw := range valid {
		if err := ValidateCommand([]byte(raw)); err != nil {
			t.Errorf("ValidateCommand(%s) = %v, want nil", raw, err)
		}
	}

	invalid := []string{
		`not json`,
		`{"schemaVersion":1,"source":"ai","actions":[{"type":"EVIL"}]}`,
		`{"schemaVersion":1,"source":"ai","actions":[{"type":"EXPLAIN_OBJECT","target":42}]}`,
		`{"schemaVersion":1,"source":"ai","actions":[{"type":"SHOW_EQUATIONS","target":"cube","latex":[""]}]}`,
		`{"schemaVersion":1,"source":"ai","actions":[{"type":"CREATE_OBJECT","objectType":"cube","extra":true}]}`,
		`{"schemaVersion":1,"source":"ai","actions":[{"type":"EXPLAIN_OBJECT","target":"cube","latex":["a","b","c","d","e","f","g","h","i"]}]}`,
		`{"schemaVersion":1,"source":"ai","actions":"none"}`,
		`{"schemaVersion":1,"source":"text","actions":[{"type":"DUPLICATE_OBJECT","target":"cube","offset":[10,0]}]}`,
		`{"schemaVersion":1,"source":"text","actions":[{"type":"SET_RESOLUTION","target":"sphere","resolution":{"uSegments":0}}]}`,
		`{"schemaVersion":1,"source":"text","actions":[{"type":"SET_VIEW_MODE","mode":"4d"}]}`,
		`{"schemaVersion":1,"source":"text","actions":[{"type":"SET_SECTION_PLANE","axis":"w"}]}`,
		`{"schemaVersion":1,"source":"text","actions":[{"type":"MEASURE"}]}`,
	}
	for _, raw := range invalid {
		if err := ValidateCommand([]byte(raw)); err == nil {
			t.Errorf("ValidateCommand(%s) = nil, want error", raw)
		}
	}
}

func TestValidateAIInterpretParams(t *testing.T) {
	valid := `{"text":"make it see-through","sceneSummary":"{\"objects\":[]}"}`
	if err := ValidateAIInterpretParams([]byte(valid)); err != nil {
		t.Fatalf("valid params rejected: %v", err)
	}
	for _, raw := range []string{
		`{}`,
		`{"text":"" ,"sceneSummary":"{}"}`,
		`{"text":"hi"}`,
		`{"text":"hi","sceneSummary":"{}","extra":1}`,
		`{"text":"hi","sceneSummary":"` + strings.Repeat("x", 2049) + `"}`,
	} {
		if err := ValidateAIInterpretParams([]byte(raw)); err == nil {
			t.Errorf("ValidateAIInterpretParams(%s) = nil, want error", raw)
		}
	}
}

func TestCommandSchemaJSONIncludesInterpreterVocabulary(t *testing.T) {
	raw, err := CommandSchemaJSON()
	if err != nil {
		t.Fatalf("CommandSchemaJSON: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("schema is not JSON: %v", err)
	}
	defs, ok := doc["$defs"].(map[string]any)
	if !ok {
		t.Fatal("command schema is missing $defs")
	}
	for _, name := range []string{
		"ExplainObjectAction",
		"ShowEquationsAction",
		"ClarifyAction",
		"CreateObjectAction",
		"DuplicateObjectAction",
		"SetResolutionAction",
		"SetViewModeAction",
		"SetSectionPlaneAction",
		"MeasureAction",
		"ResolutionPatch",
		"ParamMap",
		"AppearancePatch",
		"Vec3",
	} {
		if _, exists := defs[name]; !exists {
			t.Errorf("command schema is missing %s", name)
		}
	}
	if strings.Contains(string(raw), "jervis.local/schemas/scene") {
		t.Fatal("structured-output schema still has external references")
	}
	// Gemini receives this JSON on its own; it must compile without a loader
	// that knows about the scene schema.
	compiler := jsonschema.NewCompiler()
	if err := compiler.AddResource("https://jervis.local/schemas/commands/command.schema.json", bytes.NewReader(raw)); err != nil {
		t.Fatalf("add bundled schema: %v", err)
	}
	compiled, err := compiler.Compile("https://jervis.local/schemas/commands/command.schema.json")
	if err != nil {
		t.Fatalf("bundled command schema does not compile standalone: %v", err)
	}
	var example map[string]any
	valid := `{"schemaVersion":1,"source":"ai","actions":[{"type":"CREATE_OBJECT","objectType":"cube","params":{"sideLength":{"value":50,"unit":"mm"}}}]}`
	if err := json.Unmarshal([]byte(valid), &example); err != nil {
		t.Fatal(err)
	}
	if err := compiled.Validate(example); err != nil {
		t.Fatalf("bundled schema rejects a valid command: %v", err)
	}
}
