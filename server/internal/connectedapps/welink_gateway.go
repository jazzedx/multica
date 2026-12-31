package connectedapps

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/welinkapp"
	"github.com/multica-ai/multica/server/internal/custom/welinkmcp"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// This file holds the WeLink Connected App's gateway and service seams
// (VTX-577) so the upstream gateway.go and service.go keep only thin calls.

// VerifyWeLinkInitiator revalidates the run's trusted initiator through the
// shared WeLink adapter (used by the legacy endpoint as well).
func (s *Service) VerifyWeLinkInitiator(ctx context.Context, workspaceID, userID, taskID string) (bool, string, error) {
	if s == nil || s.weLink == nil {
		return false, "", nil
	}
	return s.weLink.VerifyInitiator(ctx, workspaceID, userID, taskID)
}

// WeLinkBindingState returns the shared binding state (connected / needs_follow / not_connected).
func (s *Service) WeLinkBindingState(ctx context.Context, userID string) string {
	if s == nil || s.weLink == nil {
		return "not_connected"
	}
	return s.weLink.AccountStatus(ctx, userID)
}

// MarkWeLinkAgent records that an agent has used the native WeLink app.
func (s *Service) MarkWeLinkAgent(ctx context.Context, workspaceID, agentID pgtype.UUID) error {
	if s == nil || s.weLink == nil {
		return nil
	}
	return s.weLink.MarkAgent(ctx, util.UUIDToString(workspaceID), util.UUIDToString(agentID))
}

// MarkWeLinkAgentTx records the migration marker inside the transaction that
// changes the agent's app grant, so a failed marker write rolls the grant back.
func (s *Service) MarkWeLinkAgentTx(ctx context.Context, tx pgx.Tx, workspaceID, agentID pgtype.UUID) error {
	if s == nil || s.weLink == nil {
		return nil
	}
	return welinkapp.MarkAgentTx(ctx, tx, util.UUIDToString(workspaceID), util.UUIDToString(agentID))
}

// IsWeLinkAgentMigrated reports whether an agent has used the native WeLink app.
func (s *Service) IsWeLinkAgentMigrated(ctx context.Context, agentID pgtype.UUID) (bool, error) {
	if s == nil || s.weLink == nil {
		return false, nil
	}
	return s.weLink.IsAgentMigrated(ctx, util.UUIDToString(agentID))
}

// runWeLinkTool executes one WeLink tool call. Authorization is decided before
// the shared normalisation so legacy confirm values cannot silently grant send;
// every call re-resolves the trusted initiator and the binding.
func (s *Service) runWeLinkTool(ctx context.Context, rn *run, app db.AgentApp, toolSlug string, args map[string]any) map[string]any {
	slug := NormalizeSlug(app.ToolkitSlug)
	tool, ok := s.weLink.Tool(toolSlug)
	if !ok {
		return textResult("tool not found", true)
	}
	class := welinkapp.ClassForTool(tool.Slug)
	call := toolCall{
		workspaceID: rn.workspaceID, taskID: rn.task.ID, agentID: rn.agent.ID,
		issueID: rn.task.IssueID, chatSessionID: rn.task.ChatSessionID, triggeredBy: rn.triggeredBy,
		toolkit: slug, tool: tool.Slug, class: class,
	}
	acct, err := s.resolveAccount(ctx, rn.workspaceID, rn.triggeredBy, slug, app.AccountScope)
	call.acct = acct
	if err != nil {
		if !rn.triggeredBy.Valid {
			call.outcome, call.err = "error", "initiator_unverified"
			s.recordCall(ctx, call)
			return textResult("initiator_unverified: this run has no trusted initiating member; nothing was queued.", true)
		}
		return textResult("could not resolve the account for this app", true)
	}
	rule, err := s.accountRule(ctx, rn.workspaceID, slug, acct, class)
	if err != nil {
		return textResult("could not resolve the app policy", true)
	}
	policy, reason := welinkapp.Decide(app.Level, class, rule)
	call.reason = reason
	if refusal := s.refuseCall(ctx, rn, app, &call, policy); refusal != nil {
		return refusal
	}
	if exceeded := s.overQuota(ctx, &call); exceeded != nil {
		return textResult(exceeded.Message(), true)
	}
	in := welinkapp.CallInput{
		WorkspaceID:      util.UUIDToString(rn.workspaceID),
		UserID:           util.UUIDToString(rn.triggeredBy),
		AgentID:          util.UUIDToString(rn.agent.ID),
		TaskID:           util.UUIDToString(rn.task.ID),
		OriginatorSource: rn.task.OriginatorSource.String,
	}
	rawArgs, err := json.Marshal(args)
	if err != nil {
		rawArgs = []byte("{}")
	}
	var result map[string]any
	var deliveryID string
	var callErr error
	switch tool.Slug {
	case welinkapp.ToolSend:
		sendArgs, parseErr := welinkmcp.ParseSendArgs(rawArgs)
		if parseErr != nil {
			callErr = &welinkmcp.ToolError{Code: "invalid_arguments", Message: parseErr.Error()}
		} else {
			result, deliveryID, callErr = s.weLink.Send(ctx, in, sendArgs)
		}
	case welinkapp.ToolGetDelivery:
		getArgs, parseErr := welinkmcp.ParseGetDeliveryArgs(rawArgs)
		if parseErr != nil {
			callErr = &welinkmcp.ToolError{Code: "invalid_arguments", Message: parseErr.Error()}
		} else {
			result, callErr = s.weLink.Get(ctx, in, getArgs.DeliveryID)
		}
	default:
		callErr = &welinkmcp.ToolError{Code: "unknown_tool", Message: "unknown tool: " + tool.Slug}
	}
	if callErr != nil {
		var toolErr *welinkmcp.ToolError
		if errors.As(callErr, &toolErr) {
			call.outcome = "error"
			if toolErr.Code == "rate_limited" {
				call.outcome = "rate_limited"
			}
			call.err = truncate(toolErr.Message, 500)
			s.recordCall(ctx, call)
			return textResult(toolErr.Code+": "+toolErr.Message, true)
		}
		call.outcome, call.err = "error", truncate(callErr.Error(), 500)
		logExecutionFailure(ctx, call, "request_failed")
		s.recordCall(ctx, call)
		return textResult("the WeLink call failed: "+truncate(callErr.Error(), 500), true)
	}
	call.outcome = "ok"
	call.resultRef = deliveryID
	callID := s.recordWeLinkCall(ctx, call, deliveryID)
	if callID.Valid && result != nil {
		result["call_id"] = util.UUIDToString(callID)
	}
	return jsonResult(result)
}
