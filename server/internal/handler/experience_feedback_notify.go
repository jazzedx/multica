package handler

import (
	"context"
	"encoding/json"
	"log/slog"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/inbox"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

// notifyExperienceFeedbackMentioned tells the workspace members named in a
// feedback comment that they were mentioned. The comment belongs to the
// feedback, not to an issue, so the inbox row lands in the workspace the
// comment was posted from and carries the feedback reference for its link.
// The author, guests and non-members are skipped, and a member named twice
// gets one row.
func (h *Handler) notifyExperienceFeedbackMentioned(
	ctx context.Context,
	requestWS pgtype.UUID,
	row db.ExperienceFeedback,
	actorType, actorID, commentID, content string,
) {
	ref := experienceFeedbackDisplayID(row.TypeKey, row.Number)
	seen := map[string]bool{}
	var recipients []string
	for _, m := range util.ParseMentions(content) {
		if m.Type != "member" || m.ID == actorID || seen[m.ID] {
			continue
		}
		if _, err := util.ParseUUID(m.ID); err != nil {
			continue
		}
		seen[m.ID] = true
		recipients = append(recipients, m.ID)
	}
	if len(recipients) == 0 {
		return
	}
	details, _ := json.Marshal(map[string]string{
		"feedback_id":       uuidToString(row.ID),
		"feedback_ref":      ref,
		"feedback_type_key": row.TypeKey,
		"comment_id":        commentID,
		"mention_via":       inbox.MentionViaMember,
	})
	title := ref + " " + row.Title
	body := firstRunes(content, 500)
	actorUUID, _ := util.ParseUUID(actorID)
	for _, recipientID := range recipients {
		recipientUUID, err := util.ParseUUID(recipientID)
		if err != nil {
			continue
		}
		// A mention only reaches a person who can open the feedback page:
		// a member of the workspace the comment was posted from, and not a
		// guest (guests do not see experience feedback).
		member, err := h.Queries.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{
			UserID: recipientUUID, WorkspaceID: requestWS,
		})
		if err != nil || projectaccess.IsGuestRole(member.Role) {
			continue
		}
		if _, _, err := inbox.Deliver(ctx, h.Queries, h.Bus, inbox.Notification{Params: db.CreateInboxItemParams{
			ID:            dbid.NewV7(),
			WorkspaceID:   requestWS,
			RecipientType: "member",
			RecipientID:   recipientUUID,
			Type:          "mentioned",
			Severity:      "info",
			Title:         title,
			Body:          pgtype.Text{String: body, Valid: true},
			ActorType:     pgtype.Text{String: actorType, Valid: true},
			ActorID:       actorUUID,
			Details:       details,
		}}); err != nil {
			slog.Warn("feedback mention notification failed",
				"feedback_id", uuidToString(row.ID),
				"recipient_id", recipientID,
				"error", err)
		}
	}
}
