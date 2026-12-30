package feedbackattachment

import (
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestInlineImageDestinations(t *testing.T) {
	site := InlineImages{PublicURL: "https://files.example.org/", AppURL: "https://app.example.org"}
	id := uuid.NewString()
	path := util.AttachmentDownloadPath(id)
	img := "![image](" + path + ")"
	for _, tc := range []struct {
		name, body string
		want       bool
	}{
		{"relative", img, true},
		{"duplicate", img + "\n" + img, true},
		{"public", "![screenshot](https://files.example.org" + path + ")", true},
		{"app", "![](https://app.example.org" + path + ")", true},
		{"raw", path, false},
		{"link", "[screenshot](" + path + ")", false},
		{"code", "`" + img + "`", false},
		{"code block", "~~~md\n" + img + "\n~~~", false},
		{"other site", "![image](https://unrelated.example.org" + path + ")", false},
		{"different path", "![image](" + path + "/more)", false},
		{"escaped", "\\" + img, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := site.ids(tc.body)
			if got[util.MustParseUUID(id)] != tc.want || len(got) > 1 {
				t.Fatalf("unexpected image matches: %v", got)
			}
		})
	}
}

func TestStandaloneImage(t *testing.T) {
	user := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	file := db.Attachment{ID: pgtype.UUID{Bytes: uuid.New(), Valid: true}, ContentType: "image/png", UploaderType: "member", UploaderID: user}
	if !standaloneImage(file) {
		t.Fatal("reporter image excluded")
	}
	for _, mutate := range []func(*db.Attachment){
		func(a *db.Attachment) { a.CommentID = user },
		func(a *db.Attachment) { a.ChatSessionID = user },
		func(a *db.Attachment) { a.ChatMessageID = user },
		func(a *db.Attachment) { a.IssueID = user },
		func(a *db.Attachment) { a.FeedbackID = user },
		func(a *db.Attachment) { a.SourceContextID = user },
		func(a *db.Attachment) { a.TaskID = user },
		func(a *db.Attachment) { a.ContentType = "text/plain" },
		func(a *db.Attachment) { a.ContentType = "image/svg+xml" },
		func(a *db.Attachment) { a.UploaderType = "agent" },
	} {
		other := file
		mutate(&other)
		if standaloneImage(other) {
			t.Errorf("unexpected eligible upload: %+v", other)
		}
	}
}
