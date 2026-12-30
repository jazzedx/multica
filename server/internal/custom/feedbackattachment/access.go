// Package feedbackattachment defines which files a visible feedback record
// can expose across workspaces. Workspace membership is checked by the caller.
package feedbackattachment

import (
	"regexp"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type Reader uint8

const (
	Reviewer Reader = iota + 1
	HubTask
)

// CanRead applies only to a feedback grant. It never authorizes the other
// records an attachment might belong to, even for legacy inline images.
func CanRead(reader Reader, row db.ExperienceFeedback, att db.Attachment) bool {
	if !row.ID.Valid || !att.WorkspaceID.Valid || HasOtherBinding(att) {
		return false
	}
	source := row.SourceWorkspaceID.Valid && row.SourceWorkspaceID == att.WorkspaceID
	switch reader {
	case HubTask:
		return source && att.FeedbackID == row.ID
	case Reviewer:
		if att.FeedbackID.Valid {
			// A reviewer can also add a follow-up file in the hub itself.
			return att.FeedbackID == row.ID && (source || att.WorkspaceID == row.WorkspaceID)
		}
		if source && att.UploaderType == "member" && att.UploaderID.Valid && att.UploaderID == row.ReporterUserID {
			for _, id := range BodyAttachmentIDs(row.Body) {
				if id == att.ID {
					return true
				}
			}
		}
	}
	return false
}

func HasOtherBinding(a db.Attachment) bool {
	return a.IssueID.Valid || a.CommentID.Valid || a.ChatSessionID.Valid ||
		a.ChatMessageID.Valid || a.TaskID.Valid || a.SourceContextID.Valid
}

// Parse the full path so a suffix after /download cannot authorize a file.
var bodyURL = regexp.MustCompile(`(?i)(?:https?://[^)\s]+)?/api/attachments/[0-9a-f-]{36}/download[^)\s"'<>]*`)

func BodyAttachmentIDs(body string) []pgtype.UUID {
	var ids []pgtype.UUID
	for _, raw := range bodyURL.FindAllString(body, -1) {
		if id, ok := util.AttachmentIDFromDownloadURL(raw); ok {
			ids = append(ids, util.MustParseUUID(id))
		}
	}
	return ids
}
