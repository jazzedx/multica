package knowledgebase

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/pkg/llm"
)

type fakeImageModel struct {
	reply     string
	err       error
	gotModel  string
	gotPrompt string
	gotMIME   string
}

func (f *fakeImageModel) GenerateJSONWithAttachments(ctx context.Context, model, systemPrompt, userPrompt string, attachments []llm.FileAttachment, temperature float64, maxCompletionTokens int64) (string, error) {
	f.gotModel = model
	f.gotPrompt = userPrompt
	if len(attachments) > 0 {
		f.gotMIME = attachments[0].ContentType
	}
	return f.reply, f.err
}

type fakeAudioTranscriber struct {
	text     string
	err      error
	gotModel string
}

func (f *fakeAudioTranscriber) TranscribeAudio(ctx context.Context, model, filename string, data []byte) (string, error) {
	f.gotModel = model
	return f.text, f.err
}

func TestAttachmentMediaKind(t *testing.T) {
	cases := []struct {
		filename    string
		contentType string
		want        MediaKind
	}{
		{"拣货看板截图.png", "image/png", MediaKindImage},
		{"photo.JPEG", "", MediaKindImage},
		{"scan.webp", "", MediaKindImage},
		{"访谈录音-04.m4a", "audio/mp4", MediaKindAudio},
		{"voice.mp3", "", MediaKindAudio},
		{"clip.webm", "audio/webm", MediaKindAudio},
		{"clip.webm", "video/webm", MediaKindNone},
		{"unknown", "image/png", MediaKindImage},
		{"访谈.pdf", "application/pdf", MediaKindNone},
		{"rules.docx", "", MediaKindNone},
	}
	for _, tc := range cases {
		if got := AttachmentMediaKind(tc.filename, tc.contentType); got != tc.want {
			t.Errorf("AttachmentMediaKind(%q, %q) = %q, want %q", tc.filename, tc.contentType, got, tc.want)
		}
	}
}

func TestExtractMediaTextImageOCR(t *testing.T) {
	t.Setenv("MULTICA_LLM_MEDIA_MODEL", "vision-x")
	model := &fakeImageModel{reply: "```json\n{\"text\":\"库存看板\\n待拣 12 单\"}\n```"}
	text, err := ExtractMediaText(context.Background(), MediaKindImage, model, "截图.png", "image/png", []byte("png"))
	if err != nil {
		t.Fatalf("ExtractMediaText: %v", err)
	}
	if text != "库存看板\n待拣 12 单" {
		t.Fatalf("text = %q", text)
	}
	if model.gotModel != "vision-x" || model.gotMIME != "image/png" {
		t.Fatalf("model=%q mime=%q", model.gotModel, model.gotMIME)
	}
	if !strings.Contains(model.gotPrompt, "逐字识别") {
		t.Fatalf("prompt = %q", model.gotPrompt)
	}
}

func TestExtractMediaTextErrors(t *testing.T) {
	unsupported := &fakeImageModel{err: llm.ErrUnsupportedAttachment}
	if _, err := ExtractMediaText(context.Background(), MediaKindImage, unsupported, "a.png", "image/png", []byte("x")); !errors.Is(err, ErrMediaModelUnavailable) {
		t.Fatalf("unsupported err = %v", err)
	}
	empty := &fakeImageModel{reply: `{"text":"  "}`}
	if _, err := ExtractMediaText(context.Background(), MediaKindImage, empty, "a.png", "image/png", []byte("x")); !errors.Is(err, ErrMediaTextEmpty) {
		t.Fatalf("empty err = %v", err)
	}
	bad := &fakeImageModel{reply: "not json"}
	if _, err := ExtractMediaText(context.Background(), MediaKindImage, bad, "a.png", "image/png", []byte("x")); !errors.Is(err, ErrUnreadableMedia) {
		t.Fatalf("bad json err = %v", err)
	}
	if _, err := ExtractMediaText(context.Background(), MediaKindImage, nil, "a.png", "image/png", []byte("x")); !errors.Is(err, ErrMediaModelUnavailable) {
		t.Fatalf("nil model err = %v", err)
	}
}

func TestExtractMediaTextAudio(t *testing.T) {
	t.Setenv("MULTICA_LLM_TRANSCRIPTION_MODEL", "whisper-large")
	model := &fakeAudioTranscriber{text: "张明：库存盘点每月一次。\n李华：好的。"}
	text, err := ExtractMediaText(context.Background(), MediaKindAudio, model, "录音.m4a", "audio/mp4", []byte("audio"))
	if err != nil {
		t.Fatalf("ExtractMediaText: %v", err)
	}
	if text != "张明：库存盘点每月一次。\n李华：好的。" {
		t.Fatalf("text = %q", text)
	}
	if model.gotModel != "whisper-large" {
		t.Fatalf("model = %q", model.gotModel)
	}
	failed := &fakeAudioTranscriber{err: llm.ErrAudioTranscriptionUnsupported}
	if _, err := ExtractMediaText(context.Background(), MediaKindAudio, failed, "a.mp3", "audio/mpeg", []byte("x")); !errors.Is(err, ErrMediaModelUnavailable) {
		t.Fatalf("unsupported err = %v", err)
	}
	empty := &fakeAudioTranscriber{text: "   "}
	if _, err := ExtractMediaText(context.Background(), MediaKindAudio, empty, "a.mp3", "audio/mpeg", []byte("x")); !errors.Is(err, ErrMediaTextEmpty) {
		t.Fatalf("empty err = %v", err)
	}
}

func TestExtractMediaTextTruncatesToRuneBudget(t *testing.T) {
	t.Setenv("MULTICA_LLM_TRANSCRIPTION_MODEL", "")
	long := strings.Repeat("字", MaxExtractedDocumentTextRunes+50)
	model := &fakeAudioTranscriber{text: long}
	text, err := ExtractMediaText(context.Background(), MediaKindAudio, model, "long.m4a", "", []byte("x"))
	if err != nil {
		t.Fatalf("ExtractMediaText: %v", err)
	}
	if got := len([]rune(text)); got != MaxExtractedDocumentTextRunes {
		t.Fatalf("runes = %d, want %d", got, MaxExtractedDocumentTextRunes)
	}
}
