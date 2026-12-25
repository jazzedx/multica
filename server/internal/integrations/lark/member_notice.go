package lark

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// SendMemberNotice resolves the current binding at send time. A missing or
// revoked binding never falls back to a chat or a different workspace.
func (s *InstallationService) SendMemberNotice(ctx context.Context, client APIClient, workspaceID, userID pgtype.UUID, text, noticeID string) error {
	binding, err := s.queries.FindChannelBindingForMember(ctx, db.FindChannelBindingForMemberParams{
		WorkspaceID: workspaceID, MulticaUserID: userID, ChannelType: channelTypeFeishu,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	inst, err := s.GetInWorkspace(ctx, binding.InstallationID, workspaceID)
	if err != nil || inst.Status != string(InstallationActive) {
		return err
	}
	creds, err := installationCredentialsFor(inst, s)
	if err != nil {
		return err
	}
	_, err = client.SendTextMessage(ctx, SendTextParams{
		InstallationID: creds, OpenID: OpenID(binding.ChannelUserID), Text: text, UUID: noticeID,
	})
	return err
}
