package feedbackattachment

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// InlineImages accepts only the stable download URLs emitted by this site.
// A URL in text, a code sample or a normal link does not embed an image.
type InlineImages struct {
	PublicURL string
	AppURL    string
}

func (site InlineImages) ids(body string) map[pgtype.UUID]bool {
	if !strings.Contains(body, "/api/attachments/") {
		return nil
	}
	ids := make(map[pgtype.UUID]bool)
	doc := goldmark.DefaultParser().Parse(text.NewReader([]byte(body)))
	_ = ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		img, ok := n.(*ast.Image)
		if !ok || !entering {
			return ast.WalkContinue, nil
		}
		raw := string(img.Destination)
		id, ok := util.AttachmentIDFromDownloadURL(raw)
		if !ok {
			return ast.WalkContinue, nil
		}
		path := util.AttachmentDownloadPath(id)
		switch raw {
		case path, strings.TrimRight(site.PublicURL, "/") + path, strings.TrimRight(site.AppURL, "/") + path:
			ids[util.MustParseUUID(id)] = true
		}
		return ast.WalkContinue, nil
	})
	return ids
}

func standaloneImage(a db.Attachment) bool {
	if a.FeedbackID.Valid || HasOtherBinding(a) || a.UploaderType != "member" || !a.UploaderID.Valid {
		return false
	}
	switch a.ContentType {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp":
		return true
	}
	return false
}

// Only consider a single feedback from the uploader in the source workspace.
// The query returns up to two rows, which is sufficient to reject ambiguity.
func uniqueReport(ctx context.Context, q *db.Queries, hub pgtype.UUID, a db.Attachment) (db.ExperienceFeedback, error) {
	rows, err := q.ListExperienceFeedbackByLegacyAttachment(ctx, db.ListExperienceFeedbackByLegacyAttachmentParams{
		WorkspaceID: hub, SourceWorkspaceID: a.WorkspaceID, ReporterUserID: a.UploaderID,
		AttachmentPath: pgtype.Text{String: util.AttachmentDownloadPath(util.UUIDToString(a.ID)), Valid: true},
	})
	if err != nil {
		return db.ExperienceFeedback{}, err
	}
	if len(rows) != 1 {
		return db.ExperienceFeedback{}, pgx.ErrNoRows
	}
	return rows[0], nil
}

// BindNew runs inside the feedback write transaction. Bind only new image
// nodes saved by the reporter in the source workspace. Explicit attachments
// are already bound. An edit must not claim images from the old body.
func (site InlineImages) BindNew(ctx context.Context, q *db.Queries, row db.ExperienceFeedback, before string, ws, author pgtype.UUID, limit int) error {
	if row.SourceWorkspaceID != ws || !author.Valid || author != row.ReporterUserID || row.Body == before || limit <= 0 {
		return nil
	}
	added := site.ids(row.Body)
	if len(added) == 0 {
		return nil
	}
	for id := range site.ids(before) {
		delete(added, id)
	}
	if len(added) == 0 {
		return nil
	}
	ids := make([]pgtype.UUID, 0, len(added))
	for id := range added {
		ids = append(ids, id)
	}
	files, err := q.ListAttachmentsByIDs(ctx, db.ListAttachmentsByIDsParams{WorkspaceID: ws, AttachmentIds: ids})
	if err != nil {
		return err
	}
	for _, a := range files {
		if !standaloneImage(a) || a.UploaderID != author {
			continue
		}
		// Bound the number of lookups while the feedback transaction is open,
		// even if every candidate turns out to have ambiguous ownership.
		if limit <= 0 {
			break
		}
		limit--
		candidate, err := uniqueReport(ctx, q, row.WorkspaceID, a)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if candidate.ID != row.ID {
			continue
		}
		_, err = q.BindAttachmentToFeedback(ctx, db.BindAttachmentToFeedbackParams{
			WorkspaceID: ws, ID: a.ID, FeedbackID: row.ID, UploaderType: "member", UploaderID: author,
		})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
	}
	return nil
}

// LegacyReport verifies an inline image against the original submission. Never
// bind or modify old data on a read. The handler separately checks the task's
// human trigger, membership, feedback visibility and normal reviewer access.
func (site InlineImages) LegacyReport(ctx context.Context, q *db.Queries, hub pgtype.UUID, a db.Attachment) (db.ExperienceFeedback, error) {
	if !standaloneImage(a) {
		return db.ExperienceFeedback{}, pgx.ErrNoRows
	}
	row, err := uniqueReport(ctx, q, hub, a)
	if err != nil {
		return db.ExperienceFeedback{}, err
	}
	if !row.SubmittedByType.Valid || row.SubmittedByType.String != "member" || row.SubmittedByID != a.UploaderID ||
		!row.CreatedAt.Valid || !a.CreatedAt.Valid || a.CreatedAt.Time.After(row.CreatedAt.Time) || !site.ids(row.Body)[a.ID] {
		return db.ExperienceFeedback{}, pgx.ErrNoRows
	}
	// Hub managers can edit other people's feedback. A later edit by a
	// different actor must not make a reporter's private upload readable.
	events, err := q.ListExperienceFeedbackEvents(ctx, db.ListExperienceFeedbackEventsParams{WorkspaceID: hub, FeedbackID: row.ID})
	if err != nil {
		return db.ExperienceFeedback{}, err
	}
	for _, event := range events {
		if event.Kind != "system" || (event.ActorType == "member" && event.ActorID == a.UploaderID) {
			continue
		}
		var p struct {
			Action string `json:"action"`
		}
		if json.Unmarshal(event.Payload, &p) != nil || p.Action == "updated" {
			return db.ExperienceFeedback{}, pgx.ErrNoRows
		}
	}
	return row, nil
}
