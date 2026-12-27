package llm

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"path"
	"strings"

	openai "github.com/openai/openai-go/v3"
)

// ErrAudioTranscriptionUnsupported means the configured model channel does not
// expose an OpenAI-compatible audio transcription endpoint (or rejected the
// model). Callers surface this as an explicit unavailable reason rather than
// silently treating the audio as empty.
var ErrAudioTranscriptionUnsupported = errors.New("llm: audio transcription not supported by configured channel")

// DefaultTranscriptionModel is used when the caller does not name one.
const DefaultTranscriptionModel = "whisper-1"

// TranscribeAudio posts the audio bytes to the OpenAI-compatible
// /audio/transcriptions endpoint (multipart/form-data: file, model,
// response_format=json) and returns the "text" field. It reuses this client's
// base URL, API key, HTTP client and retry budget; interactive timeouts are
// owned by the caller's deadline.
func (c *Client) TranscribeAudio(ctx context.Context, model, filename string, data []byte) (string, error) {
	if !c.Enabled() {
		return "", ErrNotConfigured
	}
	if len(data) == 0 {
		return "", errors.New("llm: empty audio input")
	}
	effectiveModel := strings.TrimSpace(model)
	if effectiveModel == "" {
		effectiveModel = DefaultTranscriptionModel
	}
	name := strings.TrimSpace(filename)
	if name == "" {
		name = "audio"
	}
	ctx, cancel := withDefaultTimeout(ctx)
	defer cancel()

	res, err := c.sdk.Audio.Transcriptions.New(ctx, openai.AudioTranscriptionNewParams{
		File:           openai.File(bytes.NewReader(data), name, audioContentType(name)),
		Model:          openai.AudioModel(effectiveModel),
		ResponseFormat: openai.AudioResponseFormatJSON,
	})
	if err != nil {
		if isUnsupportedTranscriptionError(err) {
			return "", fmt.Errorf("%w: %v", ErrAudioTranscriptionUnsupported, err)
		}
		return "", err
	}
	if res == nil {
		return "", errors.New("llm: audio transcription returned no response")
	}
	return res.Text, nil
}

func isUnsupportedTranscriptionError(err error) bool {
	if errors.Is(err, ErrAudioTranscriptionUnsupported) {
		return true
	}
	var apiErr *openai.Error
	if !errors.As(err, &apiErr) {
		return false
	}
	switch apiErr.StatusCode {
	case 404, 405, 415, 422:
		return true
	case 400:
	default:
		return false
	}
	message := strings.ToLower(apiErr.Message + " " + apiErr.Code + " " + apiErr.Type + " " + apiErr.Param)
	for _, token := range []string{"transcription", "audio", "model", "unsupported", "not found", "not_found"} {
		if strings.Contains(message, token) {
			return true
		}
	}
	return false
}

func audioContentType(filename string) string {
	switch strings.ToLower(path.Ext(filename)) {
	case ".mp3":
		return "audio/mpeg"
	case ".m4a":
		return "audio/mp4"
	case ".wav":
		return "audio/wav"
	case ".ogg":
		return "audio/ogg"
	case ".flac":
		return "audio/flac"
	case ".aac":
		return "audio/aac"
	case ".webm":
		return "audio/webm"
	}
	return "application/octet-stream"
}
