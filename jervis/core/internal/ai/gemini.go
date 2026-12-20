package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jervis/jervis/core/internal/schema"
)

// GeminiConfig is all provider configuration. Model name and temperature are
// passed in by the core's flags/environment; they are never hardcoded in the
// request path.
type GeminiConfig struct {
	// Endpoint is the API base, e.g. https://generativelanguage.googleapis.com/v1beta.
	Endpoint string
	// APIKey comes from Windows Credential Manager (or a test fake).
	APIKey string
	// Model is the provider model identifier from configuration.
	Model string
	// Temperature is the sampling temperature from configuration.
	Temperature float64
	// HTTPClient is optional; tests can inject one.
	HTTPClient *http.Client
}

// Gemini implements Interpreter and ChatInterpreter using Gemini's JSON
// response-schema mode.
type Gemini struct {
	endpoint    string
	apiKey      string
	model       string
	temperature float64
	client      *http.Client
}

// NewGemini validates provider configuration and builds the client.
func NewGemini(cfg GeminiConfig) (*Gemini, error) {
	if strings.TrimSpace(cfg.Model) == "" {
		return nil, errors.New("ai: Gemini model is not configured")
	}
	if strings.TrimSpace(cfg.Endpoint) == "" {
		return nil, errors.New("ai: Gemini endpoint is not configured")
	}
	if strings.TrimSpace(cfg.APIKey) == "" {
		return nil, errors.New("ai: Gemini API key is not configured")
	}
	if math.IsNaN(cfg.Temperature) || math.IsInf(cfg.Temperature, 0) || cfg.Temperature < 0 || cfg.Temperature > 2 {
		return nil, errors.New("ai: Gemini temperature must be between 0 and 2")
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	return &Gemini{
		endpoint:    strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/"),
		apiKey:      cfg.APIKey,
		model:       strings.TrimSpace(cfg.Model),
		temperature: cfg.Temperature,
		client:      client,
	}, nil
}

type geminiRequest struct {
	SystemInstruction geminiContent          `json:"systemInstruction"`
	Contents          []geminiContent        `json:"contents"`
	GenerationConfig  geminiGenerationConfig `json:"generationConfig"`
}

type geminiContent struct {
	Role  string       `json:"role,omitempty"`
	Parts []geminiPart `json:"parts"`
}

type geminiPart struct {
	Text string `json:"text"`
}

type geminiGenerationConfig struct {
	Temperature      float64 `json:"temperature"`
	ResponseMimeType string  `json:"responseMimeType"`
	ResponseSchema   any     `json:"responseJsonSchema"`
}

type geminiResponse struct {
	Candidates []struct {
		Content struct {
			Parts []struct {
				Text string `json:"text"`
			} `json:"parts"`
		} `json:"content"`
	} `json:"candidates"`
	PromptFeedback struct {
		BlockReason string `json:"blockReason"`
	} `json:"promptFeedback"`
}

// Interpret performs one command-interpretation request. Resilience (timeout,
// retry, breaker) wraps this call in Service.
func (g *Gemini) Interpret(ctx context.Context, text, sceneSummary string) (Commands, error) {
	systemPrompt, err := BuildSystemPrompt(sceneSummary)
	if err != nil {
		return nil, err
	}
	schemaRaw, err := schema.CommandSchemaJSON()
	if err != nil {
		return nil, err
	}
	var responseSchema any
	if err := json.Unmarshal(schemaRaw, &responseSchema); err != nil {
		return nil, fmt.Errorf("ai: decode command schema: %w", err)
	}

	// User text is passed as data in a JSON wrapper, never mixed into the
	// system prompt.
	quoted, err := json.Marshal(text)
	if err != nil {
		return nil, err
	}
	userData := `{"commandText":` + string(quoted) + `}`
	return g.post(ctx, systemPrompt, []geminiContent{{Role: "user", Parts: []geminiPart{{Text: userData}}}}, responseSchema)
}

// Chat performs one assistant-chat request. The bounded history and message
// are sent as data in a JSON wrapper; the API key is only sent in a header.
func (g *Gemini) Chat(ctx context.Context, text, sceneSummary string, history []ChatMessage) (Commands, error) {
	systemPrompt, err := BuildChatSystemPrompt(sceneSummary)
	if err != nil {
		return nil, err
	}
	schemaRaw, err := BuildChatResponseSchema()
	if err != nil {
		return nil, err
	}
	var responseSchema any
	if err := json.Unmarshal(schemaRaw, &responseSchema); err != nil {
		return nil, fmt.Errorf("ai: decode chat schema: %w", err)
	}
	conversation := make([]ChatMessage, len(history))
	copy(conversation, history)
	userData, err := json.Marshal(struct {
		Message      string        `json:"message"`
		Conversation []ChatMessage `json:"conversation"`
	}{
		Message:      text,
		Conversation: conversation,
	})
	if err != nil {
		return nil, err
	}
	return g.post(ctx, systemPrompt, []geminiContent{{Role: "user", Parts: []geminiPart{{Text: string(userData)}}}}, responseSchema)
}

func (g *Gemini) post(ctx context.Context, systemPrompt string, contents []geminiContent, responseSchema any) (Commands, error) {
	payload := geminiRequest{
		SystemInstruction: geminiContent{Parts: []geminiPart{{Text: systemPrompt}}},
		Contents:          contents,
		GenerationConfig: geminiGenerationConfig{
			Temperature:      g.temperature,
			ResponseMimeType: "application/json",
			ResponseSchema:   responseSchema,
		},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}

	endpoint := g.endpoint + "/models/" + url.PathEscape(g.model) + ":generateContent"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	// The key is sent in a header so it is not part of the URL, request logs or
	// error messages.
	req.Header.Set("x-goog-api-key", g.apiKey)

	resp, err := g.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, &TransientError{Err: ctx.Err()}
		}
		return nil, &TransientError{Err: fmt.Errorf("ai: Gemini request failed: %w", err)}
	}
	defer resp.Body.Close()
	responseBody, readErr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if readErr != nil {
		return nil, &TransientError{Err: fmt.Errorf("ai: Gemini response read failed: %w", readErr)}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		statusErr := fmt.Errorf("ai: Gemini returned HTTP %d", resp.StatusCode)
		if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
			return nil, &TransientError{Err: statusErr}
		}
		return nil, statusErr
	}

	var parsed geminiResponse
	if err := json.Unmarshal(responseBody, &parsed); err != nil {
		// Return the raw body so the service rejects it as invalid output and
		// records exactly what came back.
		return Commands(responseBody), nil
	}
	if len(parsed.Candidates) == 0 || len(parsed.Candidates[0].Content.Parts) == 0 {
		if parsed.PromptFeedback.BlockReason != "" {
			return Commands(responseBody), nil
		}
		return Commands(responseBody), nil
	}
	var out strings.Builder
	for _, part := range parsed.Candidates[0].Content.Parts {
		out.WriteString(part.Text)
	}
	return Commands(strings.TrimSpace(out.String())), nil
}
