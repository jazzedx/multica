package handler

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// feedbackAttachmentPayload is the event payload for a file added to or
// removed from a feedback. It keeps the name, which the attachment row takes
// with it when the file is removed.
func feedbackAttachmentPayload(action, attachmentID, filename string) []byte {
	payload, _ := json.Marshal(map[string]string{
		"action":        action,
		"attachment_id": attachmentID,
		"filename":      filename,
	})
	return payload
}

// setFeedbackEventAttachment names the file of an attachment entry. Entries
// from before the name was recorded take it from names.
func setFeedbackEventAttachment(view *ExperienceFeedbackEventView, p feedbackEventPayload, names map[string]string) {
	if (p.Action != "attachment_added" && p.Action != "attachment_removed") || p.AttachmentID == "" {
		return
	}
	name := p.Filename
	if name == "" {
		name = names[p.AttachmentID]
	}
	view.Attachment = &ExperienceFeedbackEventAttachmentView{ID: p.AttachmentID, Filename: name}
}

// deleteAttachmentWithFeedbackHistory runs an attachment delete under its
// owner locks. When the file belongs to a feedback, the same transaction adds
// the removal to the feedback's history, and open feedback pages are told
// once it is committed.
func (h *Handler) deleteAttachmentWithFeedbackHistory(r *http.Request, workspaceID, userID string, att db.Attachment, write func(*db.Queries) error) error {
	ctx := r.Context()
	actorType, actorID := h.resolveActor(r, userID, workspaceID)
	var feedback *db.RecordFeedbackAttachmentRemovedRow
	err := h.withAttachmentOwnerLock(ctx, att, func(qtx *db.Queries) error {
		feedback = nil
		// The file may have been bound to a feedback since the caller read it.
		fresh, err := qtx.GetAttachment(ctx, db.GetAttachmentParams{ID: att.ID, WorkspaceID: att.WorkspaceID})
		if err != nil {
			return err
		}
		if err := write(qtx); err != nil {
			return err
		}
		if !fresh.FeedbackID.Valid {
			return nil
		}
		row, err := qtx.RecordFeedbackAttachmentRemoved(ctx, db.RecordFeedbackAttachmentRemovedParams{
			FeedbackID: fresh.FeedbackID,
			ActorType:  actorType,
			ActorID:    parseUUID(actorID),
			Payload:    feedbackAttachmentPayload("attachment_removed", uuidToString(fresh.ID), fresh.Filename),
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil // The feedback is gone; its history went with it.
		}
		if err != nil {
			return err
		}
		feedback = &row
		return nil
	})
	if err == nil && feedback != nil {
		h.publishExperienceFeedbackChange(workspaceID, feedback.WorkspaceID, feedback.SourceWorkspaceID)
	}
	return err
}
