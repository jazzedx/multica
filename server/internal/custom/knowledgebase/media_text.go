package knowledgebase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"strings"

	"github.com/multica-ai/multica/server/pkg/llm"
)

const (
	// MaxImageTextBytes matches the workbench's direct-to-model attachment cap.
	MaxImageTextBytes int64 = 10 << 20
	// MaxAudioTextBytes is the OpenAI Whisper single-file upload ceiling.
	MaxAudioTextBytes int64 = 25 << 20

	ocrSystemPrompt = "你是 OCR 引擎，只输出 JSON 对象 {\"text\":\"...\"}"
	ocrUserPrompt   = "逐字识别图片中全部可见文字与界面元素标签，按阅读顺序输出并保留换行，不要总结、推断或补充不可见内容"
)

// MediaKind classifies an attachment handled by the media extraction path.
type MediaKind string

const (
	MediaKindNone  MediaKind = ""
	MediaKindImage MediaKind = "image"
	MediaKindAudio MediaKind = "audio"
)

var (
	// ErrMediaModelUnavailable means the configured model channel cannot handle
	// the requested modality (disabled, unsupported input, or rejected model).
	ErrMediaModelUnavailable = errors.New("media model unavailable")
	// ErrMediaTextEmpty means the model returned no usable text.
	ErrMediaTextEmpty = errors.New("media text empty")
	// ErrUnreadableMedia means the media bytes or model reply could not be read.
	ErrUnreadableMedia = errors.New("unreadable media")
)

var imageMediaExtensions = map[string]bool{
	".png": true, ".jpg": true, ".jpeg": true, ".webp": true, ".gif": true,
}

var audioMediaExtensions = map[string]bool{
	".m4a": true, ".mp3": true, ".wav": true, ".ogg": true, ".flac": true, ".aac": true,
}

// AttachmentMediaKind reports whether filename/contentType identifies an image
// or audio attachment that goes through OCR / transcription.
func AttachmentMediaKind(filename, contentType string) MediaKind {
	normalized := strings.ReplaceAll(strings.TrimSpace(filename), `\`, "/")
	ext := strings.ToLower(path.Ext(normalized))
	mime := strings.ToLower(strings.TrimSpace(strings.Split(contentType, ";")[0]))
	switch {
	case imageMediaExtensions[ext]:
		return MediaKindImage
	case audioMediaExtensions[ext]:
		return MediaKindAudio
	case ext == ".webm":
		if strings.HasPrefix(mime, "audio/") {
			return MediaKindAudio
		}
		return MediaKindNone
	}
	if mime == "image/png" || mime == "image/jpeg" || mime == "image/webp" || mime == "image/gif" {
		return MediaKindImage
	}
	if strings.HasPrefix(mime, "audio/") {
		return MediaKindAudio
	}
	return MediaKindNone
}

// ImageTextModel is the OCR seam over llm.Client's attachment-capable JSON call.
type ImageTextModel interface {
	GenerateJSONWithAttachments(ctx context.Context, model, systemPrompt, userPrompt string, attachments []llm.FileAttachment, temperature float64, maxCompletionTokens int64) (string, error)
}

// AudioTranscriber is the audio transcription seam over llm.Client.
type AudioTranscriber interface {
	TranscribeAudio(ctx context.Context, model, filename string, data []byte) (string, error)
}

// ExtractMediaText runs OCR (image) or transcription (audio) through the
// configured model channel and returns normalized text bounded by
// MaxExtractedDocumentTextRunes.
func ExtractMediaText(ctx context.Context, kind MediaKind, model any, filename, contentType string, data []byte) (string, error) {
	if kind != MediaKindImage && kind != MediaKindAudio {
		return "", ErrUnreadableMedia
	}
	if len(data) == 0 {
		return "", ErrUnreadableMedia
	}
	switch kind {
	case MediaKindImage:
		return extractImageText(ctx, model, filename, contentType, data)
	case MediaKindAudio:
		return extractAudioText(ctx, model, filename, data)
	default:
		return "", ErrUnreadableMedia
	}
}

func extractImageText(ctx context.Context, model any, filename, contentType string, data []byte) (string, error) {
	ocrModel, ok := model.(ImageTextModel)
	if !ok || ocrModel == nil {
		return "", ErrMediaModelUnavailable
	}
	modelName := strings.TrimSpace(os.Getenv("MULTICA_LLM_MEDIA_MODEL"))
	mime := imageContentType(filename, contentType)
	raw, err := ocrModel.GenerateJSONWithAttachments(
		ctx,
		modelName,
		ocrSystemPrompt,
		ocrUserPrompt,
		[]llm.FileAttachment{{Name: filename, ContentType: mime, Data: data}},
		0,
		8192,
	)
	if err != nil {
		return "", mapModelError(ctx, err)
	}
	text, err := parseOCRReply(raw)
	if err != nil {
		return "", err
	}
	text = normalizeDocumentText(text)
	if text == "" {
		return "", ErrMediaTextEmpty
	}
	return text, nil
}

func extractAudioText(ctx context.Context, model any, filename string, data []byte) (string, error) {
	transcriber, ok := model.(AudioTranscriber)
	if !ok || transcriber == nil {
		return "", ErrMediaModelUnavailable
	}
	modelName := strings.TrimSpace(os.Getenv("MULTICA_LLM_TRANSCRIPTION_MODEL"))
	raw, err := transcriber.TranscribeAudio(ctx, modelName, filename, data)
	if err != nil {
		return "", mapModelError(ctx, err)
	}
	text := normalizeDocumentText(raw)
	if text == "" {
		return "", ErrMediaTextEmpty
	}
	return text, nil
}

func mapModelError(ctx context.Context, err error) error {
	if errors.Is(err, llm.ErrUnsupportedAttachment) || errors.Is(err, llm.ErrAudioTranscriptionUnsupported) || errors.Is(err, llm.ErrNotConfigured) {
		return fmt.Errorf("%w: %v", ErrMediaModelUnavailable, err)
	}
	if ctx.Err() != nil {
		return fmt.Errorf("%w: %v", ctx.Err(), err)
	}
	return err
}

func parseOCRReply(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	trimmed = strings.TrimPrefix(trimmed, "```json")
	trimmed = strings.TrimPrefix(trimmed, "```")
	trimmed = strings.TrimSuffix(trimmed, "```")
	trimmed = strings.TrimSpace(trimmed)
	var payload struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal([]byte(trimmed), &payload); err != nil {
		return "", fmt.Errorf("%w: %v", ErrUnreadableMedia, err)
	}
	if strings.TrimSpace(payload.Text) == "" {
		return "", ErrMediaTextEmpty
	}
	return payload.Text, nil
}

func imageContentType(filename, contentType string) string {
	switch strings.ToLower(path.Ext(strings.ReplaceAll(strings.TrimSpace(filename), `\`, "/"))) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	}
	mime := strings.ToLower(strings.TrimSpace(strings.Split(contentType, ";")[0]))
	switch mime {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
		return mime
	}
	return "image/png"
}
