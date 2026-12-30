package feedbackattachment

import (
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestCanRead(t *testing.T) {
	id := func() pgtype.UUID { return pgtype.UUID{Bytes: uuid.New(), Valid: true} }
	row := db.ExperienceFeedback{ID: id(), WorkspaceID: id(), SourceWorkspaceID: id(), ReporterUserID: id()}
	file := db.Attachment{ID: id(), WorkspaceID: row.SourceWorkspaceID, FeedbackID: row.ID, UploaderType: "member", UploaderID: row.ReporterUserID}
	path := util.AttachmentDownloadPath(util.UUIDToString(file.ID))
	row.Body = "![evidence](https://example.org" + path + "?v=1#img)"
	hub, wrongWS, unrelated, legacy := file, file, file, file
	hub.WorkspaceID = row.WorkspaceID
	wrongWS.WorkspaceID = id()
	unrelated.FeedbackID = id()
	legacy.FeedbackID = pgtype.UUID{}
	mixed, wrongUser, otherActor, legacyIssue := file, legacy, legacy, legacy
	mixed.ChatMessageID = id()
	wrongUser.UploaderID = id()
	otherActor.UploaderType = "agent"
	legacyIssue.IssueID = id()
	for _, tc := range []struct {
		name      string
		file      db.Attachment
		web, task bool
	}{
		{"bound", file, true, true},
		{"hub follow-up", hub, true, false},
		{"third workspace", wrongWS, false, false},
		{"different feedback", unrelated, false, false},
		{"mixed bindings", mixed, false, false},
		{"legacy", legacy, true, false},
		{"legacy different uploader", wrongUser, false, false},
		{"legacy different actor", otherActor, false, false},
		{"legacy issue", legacyIssue, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for reader, want := range map[Reader]bool{Reviewer: tc.web, HubTask: tc.task, 0: false} {
				if got := CanRead(reader, row, tc.file); got != want {
					t.Errorf("reader %d got %v, want %v", reader, got, want)
				}
			}
		})
	}
	for _, body := range []string{"", path + "/extra", path + "ing", util.AttachmentDownloadPath(uuid.NewString())} {
		row.Body = body
		if CanRead(Reviewer, row, legacy) {
			t.Errorf("unexpected legacy match for %q", body)
		}
	}
}
