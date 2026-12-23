package handler

import (
	"io"
	"log/slog"
	"net/http"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
)

// maxAttachmentDocumentTextBytes caps the attachment object read for text
// extraction. Materials are normally well under this; larger files stay on the
// manual 补录正文 path.
const maxAttachmentDocumentTextBytes int64 = 20 << 20

type attachmentDocumentTextResponse struct {
	Text string `json:"text"`
}

// ExtractAttachmentText — GET /api/attachments/{id}/text
//
// Extracts plain text from an Office document attachment (.docx/.xlsx/.pptx)
// so the research workbench can fill a material's 可检索文本 automatically when
// it is delivered or uploaded. Other attachment types answer 415 and keep the
// existing manual entry path.
func (h *Handler) ExtractAttachmentText(w http.ResponseWriter, r *http.Request) {
	att, ok := h.loadAttachmentForRequest(w, r)
	if !ok {
		return
	}
	if !knowledgebase.SupportsDocumentText(att.Filename) {
		writeError(w, http.StatusUnsupportedMediaType, "text extraction not supported for this file type")
		return
	}
	if h.Storage == nil {
		writeFeatureDisabled(w, "storage_not_configured", "storage not configured")
		return
	}
	if att.SizeBytes > maxAttachmentDocumentTextBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "file too large for text extraction")
		return
	}
	key := h.Storage.KeyFromURL(att.Url)
	reader, err := h.Storage.GetReader(r.Context(), key)
	if err != nil {
		slog.Error("failed to open attachment for text extraction", "id", uuidToString(att.ID), "key", key, "error", err)
		writeError(w, http.StatusNotFound, "attachment object not found")
		return
	}
	defer reader.Close()

	body, err := io.ReadAll(io.LimitReader(reader, maxAttachmentDocumentTextBytes+1))
	if err != nil {
		slog.Error("failed to read attachment body for text extraction", "id", uuidToString(att.ID), "error", err)
		writeError(w, http.StatusBadGateway, "failed to read attachment body")
		return
	}
	if int64(len(body)) > maxAttachmentDocumentTextBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "file too large for text extraction")
		return
	}

	text, err := knowledgebase.ExtractDocumentText(att.Filename, body)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "failed to extract text from document")
		return
	}
	writeJSON(w, http.StatusOK, attachmentDocumentTextResponse{Text: text})
}
