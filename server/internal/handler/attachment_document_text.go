package handler

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/storage"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// maxAttachmentDocumentTextBytes caps the attachment object read for text
// extraction. Materials are normally well under this; larger files stay on the
// manual 补录正文 path.
const maxAttachmentDocumentTextBytes int64 = 20 << 20

// Vars (not consts) so handler tests can exercise the timeout branches without
// waiting a minute.
var (
	mediaImageExtractionTimeout = 60 * time.Second
	mediaAudioExtractionTimeout = 100 * time.Second
)

type attachmentDocumentTextResponse struct {
	Text string `json:"text"`
}

// ExtractAttachmentText — GET /api/attachments/{id}/text
//
// Extracts plain text from an Office document / PDF attachment, runs OCR on
// image attachments and transcribes audio attachments so the research
// workbench can fill a material's 可检索文本 automatically. Other attachment
// types answer 415 and keep the existing manual entry path.
func (h *Handler) ExtractAttachmentText(w http.ResponseWriter, r *http.Request) {
	att, ok := h.loadAttachmentForRequest(w, r)
	if !ok {
		return
	}
	serveAttachmentText(w, r.Context(), att, h.Storage, h.LLM)
}

// serveAttachmentText holds the extraction contract after the attachment row
// has been loaded and authorized. It is separated from the route so handler
// tests can exercise every status/code branch through httptest with a fake
// object store and media model.
func serveAttachmentText(w http.ResponseWriter, ctx context.Context, att db.Attachment, store storage.Storage, model any) {
	isDocument := knowledgebase.SupportsDocumentText(att.Filename)
	mediaKind := knowledgebase.AttachmentMediaKind(att.Filename, att.ContentType)
	if isDocument {
		mediaKind = knowledgebase.MediaKindNone
	}
	if !isDocument && mediaKind == knowledgebase.MediaKindNone {
		writeErrorCode(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "text extraction not supported for this file type")
		return
	}
	if store == nil {
		writeFeatureDisabled(w, "storage_not_configured", "storage not configured")
		return
	}
	limit := maxAttachmentDocumentTextBytes
	if mediaKind == knowledgebase.MediaKindImage {
		limit = knowledgebase.MaxImageTextBytes
	} else if mediaKind == knowledgebase.MediaKindAudio {
		limit = knowledgebase.MaxAudioTextBytes
	}
	if att.SizeBytes > limit {
		writeErrorCode(w, http.StatusRequestEntityTooLarge, "payload_too_large", "file too large for text extraction")
		return
	}
	if !mediaModelReady(model) {
		if mediaKind == knowledgebase.MediaKindImage {
			writeErrorCode(w, http.StatusServiceUnavailable, "ocr_unavailable", "image text recognition is not configured")
			return
		}
		if mediaKind == knowledgebase.MediaKindAudio {
			writeErrorCode(w, http.StatusServiceUnavailable, "transcription_unavailable", "audio transcription is not configured")
			return
		}
	}
	key := store.KeyFromURL(att.Url)
	reader, err := store.GetReader(ctx, key)
	if err != nil {
		slog.Error("failed to open attachment for text extraction", "id", uuidToString(att.ID), "key", key, "error", err)
		writeError(w, http.StatusNotFound, "attachment object not found")
		return
	}
	defer reader.Close()

	body, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if err != nil {
		slog.Error("failed to read attachment body for text extraction", "id", uuidToString(att.ID), "error", err)
		writeError(w, http.StatusBadGateway, "failed to read attachment body")
		return
	}
	if int64(len(body)) > limit {
		writeErrorCode(w, http.StatusRequestEntityTooLarge, "payload_too_large", "file too large for text extraction")
		return
	}

	if isDocument {
		text, err := knowledgebase.ExtractDocumentText(att.Filename, body)
		if err != nil {
			writeErrorCode(w, http.StatusUnprocessableEntity, "media_unreadable", "failed to extract text from document")
			return
		}
		writeJSON(w, http.StatusOK, attachmentDocumentTextResponse{Text: text})
		return
	}

	timeout := mediaImageExtractionTimeout
	if mediaKind == knowledgebase.MediaKindAudio {
		timeout = mediaAudioExtractionTimeout
	}
	extractCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	text, err := knowledgebase.ExtractMediaText(extractCtx, mediaKind, model, att.Filename, att.ContentType, body)
	if err != nil {
		writeMediaExtractionError(w, mediaKind, extractCtx, err)
		return
	}
	writeJSON(w, http.StatusOK, attachmentDocumentTextResponse{Text: text})
}

func mediaModelReady(model any) bool {
	if model == nil {
		return false
	}
	client, ok := model.(interface{ Enabled() bool })
	return ok && client.Enabled()
}

func writeMediaExtractionError(w http.ResponseWriter, kind knowledgebase.MediaKind, ctx context.Context, err error) {
	unavailableCode := "ocr_unavailable"
	if kind == knowledgebase.MediaKindAudio {
		unavailableCode = "transcription_unavailable"
	}
	switch {
	case errors.Is(err, knowledgebase.ErrMediaTextEmpty):
		writeJSON(w, http.StatusOK, attachmentDocumentTextResponse{Text: ""})
	case errors.Is(err, knowledgebase.ErrMediaModelUnavailable):
		writeErrorCode(w, http.StatusServiceUnavailable, unavailableCode, "media model channel unavailable")
	case errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded):
		writeErrorCode(w, http.StatusGatewayTimeout, "media_extraction_timeout", "media extraction timed out")
	case errors.Is(err, knowledgebase.ErrUnreadableMedia):
		writeErrorCode(w, http.StatusUnprocessableEntity, "media_unreadable", "failed to extract media text")
	default:
		writeErrorCode(w, http.StatusBadGateway, "media_upstream_failed", "media extraction upstream failed")
	}
}
