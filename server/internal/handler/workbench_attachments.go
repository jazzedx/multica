package handler

import (
	"context"
	"fmt"
	"io"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/workbench"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// workbenchAttachmentLoader reads one workspace-scoped attachment's original
// bytes for the custom workbench's direct-to-model extraction fallback.
type workbenchAttachmentLoader struct {
	h *Handler
}

func (l workbenchAttachmentLoader) LoadAttachment(ctx context.Context, workspaceID pgtype.UUID, attachmentID string) (workbench.AttachmentData, error) {
	if l.h == nil || l.h.Queries == nil {
		return workbench.AttachmentData{}, fmt.Errorf("attachment store not available")
	}
	id, err := util.ParseUUID(attachmentID)
	if err != nil {
		return workbench.AttachmentData{}, fmt.Errorf("parse attachment id: %w", err)
	}
	att, err := l.h.Queries.GetAttachment(ctx, db.GetAttachmentParams{
		ID:          id,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		return workbench.AttachmentData{}, err
	}
	if l.h.Storage == nil {
		return workbench.AttachmentData{}, fmt.Errorf("storage not configured")
	}
	key := l.h.Storage.KeyFromURL(att.Url)
	reader, err := l.h.Storage.GetReader(ctx, key)
	if err != nil {
		return workbench.AttachmentData{}, err
	}
	defer reader.Close()
	data, err := io.ReadAll(io.LimitReader(reader, workbench.MaxModelAttachmentBytes+1))
	if err != nil {
		return workbench.AttachmentData{}, err
	}
	if int64(len(data)) > workbench.MaxModelAttachmentBytes {
		return workbench.AttachmentData{}, workbench.ErrAttachmentTooLarge
	}
	return workbench.AttachmentData{
		Name:        att.Filename,
		ContentType: att.ContentType,
		Data:        data,
	}, nil
}
