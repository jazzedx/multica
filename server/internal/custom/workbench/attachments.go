package workbench

import (
	"context"
	"errors"
	"net/url"
	"path"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/pkg/llm"
)

const (
	// MaxModelAttachmentBytes bounds one attachment read for direct model
	// input. Larger files stay on the manual 补录正文 path.
	MaxModelAttachmentBytes = 10 << 20
	// maxModelAttachments bounds how many original attachments one extraction
	// request forwards to the model.
	maxModelAttachments = 4
	// maxModelPDFPages bounds a scanned PDF forwarded to the model. The model
	// channel cannot slice pages, so larger PDFs return a clear reason.
	maxModelPDFPages = 100
)

// ErrAttachmentTooLarge tells the workbench handler-facing loader to stop
// reading an attachment that exceeds MaxModelAttachmentBytes.
var ErrAttachmentTooLarge = errors.New("attachment too large")

// AttachmentData is one original attachment's bytes loaded from storage.
type AttachmentData struct {
	Name        string
	ContentType string
	Data        []byte
}

// AttachmentLoader reads a workspace-scoped attachment's original bytes. The
// handler package supplies the storage-backed implementation.
type AttachmentLoader interface {
	LoadAttachment(ctx context.Context, workspaceID pgtype.UUID, attachmentID string) (AttachmentData, error)
}

// ModelAttachment is the attachment shape sent to an attachment-capable model.
// It aliases llm.FileAttachment so *llm.Client satisfies AttachmentModel.
type ModelAttachment = llm.FileAttachment

// AttachmentModel is the optional model capability that accepts PDF/image
// attachments directly when a material has no locally extracted text layer.
type AttachmentModel interface {
	GenerateJSONWithAttachments(ctx context.Context, model, systemPrompt, userPrompt string, attachments []ModelAttachment, temperature float64, maxCompletionTokens int64) (string, error)
}

var _ AttachmentModel = (*llm.Client)(nil)

var (
	attachmentDownloadPathPattern = regexp.MustCompile(`(?i)^/api/attachments/([A-Za-z0-9_-]+)(?:/(?:download|content|original))?/?$`)
	workspaceStoragePattern       = regexp.MustCompile(`(?i)^(?:/uploads)?/workspaces/[A-Za-z0-9_-]+/([A-Za-z0-9_-]+)(?:\.[A-Za-z0-9]+)?$`)
)

// attachmentIDFromURL recovers the attachment id from the durable download
// path or the workspace storage object path persisted in material Markdown.
func attachmentIDFromURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	pathPart := raw
	if parsed, err := url.Parse(raw); err == nil && parsed.Path != "" {
		pathPart = parsed.Path
	}
	if index := strings.IndexAny(pathPart, "?#"); index >= 0 {
		pathPart = pathPart[:index]
	}
	if match := attachmentDownloadPathPattern.FindStringSubmatch(pathPart); len(match) == 2 {
		return match[1]
	}
	if match := workspaceStoragePattern.FindStringSubmatch(pathPart); len(match) == 2 {
		return match[1]
	}
	return ""
}

// attachmentMediaType classifies the file types the workbench forwards
// directly to an attachment-capable model channel.
func attachmentMediaType(name, contentType string) string {
	normalized := strings.ReplaceAll(strings.TrimSpace(name), `\`, "/")
	switch strings.ToLower(path.Ext(normalized)) {
	case ".pdf":
		return "application/pdf"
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
	case "application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif":
		return mime
	}
	return ""
}

// materialAttachmentOutcome collects one attachment-backed material's prepared
// input: locally extracted text first, otherwise model-ready attachments and
// the most actionable failure reason when neither could be prepared.
type materialAttachmentOutcome struct {
	text        string
	attachments []ModelAttachment
	reason      string
}

func (e Endpoint) prepareMaterialAttachments(ctx context.Context, workspaceID pgtype.UUID, material knowledgebase.MaterialDoc) materialAttachmentOutcome {
	var outcome materialAttachmentOutcome
	if len(material.Attachments) == 0 {
		return outcome
	}
	if e.Attachments == nil {
		return outcome
	}
	seen := map[string]bool{}
	var extracted strings.Builder
	for _, attachment := range material.Attachments {
		attachmentID := attachmentIDFromURL(attachment.URL)
		if attachmentID == "" || seen[attachmentID] {
			if outcome.reason == "" {
				outcome.reason = reasonAttachmentUnreadable
			}
			continue
		}
		seen[attachmentID] = true
		loaded, err := e.Attachments.LoadAttachment(ctx, workspaceID, attachmentID)
		if err != nil {
			if outcome.reason == "" {
				if errors.Is(err, ErrAttachmentTooLarge) {
					outcome.reason = reasonAttachmentTooLarge
				} else {
					outcome.reason = reasonAttachmentUnreadable
				}
			}
			continue
		}
		name := strings.TrimSpace(attachment.Name)
		if name == "" {
			name = strings.TrimSpace(loaded.Name)
		}
		if len(loaded.Data) == 0 {
			if outcome.reason == "" {
				outcome.reason = reasonAttachmentUnreadable
			}
			continue
		}
		if knowledgebase.SupportsDocumentText(name) {
			text, err := knowledgebase.ExtractDocumentText(name, loaded.Data)
			if err != nil {
				if outcome.reason == "" {
					outcome.reason = reasonAttachmentUnreadable
				}
				continue
			}
			if text = strings.TrimSpace(text); text != "" {
				if extracted.Len() > 0 {
					extracted.WriteString("\n\n")
				}
				extracted.WriteString(text)
				continue
			}
			// A PDF without a text layer (for example a scan) falls through to
			// the model attachment path.
		}
		mime := attachmentMediaType(name, loaded.ContentType)
		if mime == "" {
			if outcome.reason == "" {
				outcome.reason = reasonAttachmentUnsupported
			}
			continue
		}
		if len(loaded.Data) > MaxModelAttachmentBytes {
			outcome.reason = reasonAttachmentTooLarge
			continue
		}
		if mime == "application/pdf" {
			pages, err := knowledgebase.PDFPageCount(loaded.Data)
			if err != nil {
				if outcome.reason == "" {
					outcome.reason = reasonAttachmentUnreadable
				}
				continue
			}
			if pages > maxModelPDFPages {
				outcome.reason = reasonAttachmentTooLarge
				continue
			}
		}
		if len(outcome.attachments) >= maxModelAttachments {
			outcome.reason = reasonAttachmentTooLarge
			break
		}
		outcome.attachments = append(outcome.attachments, ModelAttachment{
			Name:        name,
			ContentType: mime,
			Data:        loaded.Data,
		})
	}
	if extracted.Len() > 0 {
		outcome.text = extracted.String()
		outcome.attachments = nil
	}
	return outcome
}
