package service

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/attribution"
	"github.com/multica-ai/multica/server/internal/custom/workbench"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// WorkbenchChatTurnParams carries the server-built prompt and metadata for one
// workbench assistant turn executed as a regular chat task on a hidden
// origin='workbench' chat session.
type WorkbenchChatTurnParams struct {
	TaskID          pgtype.UUID
	Agent           db.Agent
	WorkspaceID     pgtype.UUID
	InitiatorUserID pgtype.UUID
	Title           string
	Prompt          string
	ContextPatch    []byte
}

// SendWorkbenchChatTurn creates one hidden carrier chat session and its
// ordinary chat task in a single transaction: the session, task, task input
// owner, user chat message carrying Prompt and session touch all commit
// together. Attribution, requester timezone and readiness checks mirror the
// direct chat send path, while the carrier session stays invisible to every
// user-facing chat query.
func (s *TaskService) SendWorkbenchChatTurn(ctx context.Context, p WorkbenchChatTurnParams) (db.AgentTaskQueue, db.ChatSession, error) {
	sessionID := dbid.NewV7()
	attr := attribution.DirectHumanRun(p.InitiatorUserID, attribution.EvidenceChat, sessionID)
	attr, err := s.applyAttributionFallback(ctx, attr, p.Agent)
	if err != nil {
		return db.AgentTaskQueue{}, db.ChatSession{}, err
	}
	attrSource, _, attrEvidenceKind, attrEvidenceRef := attributionCreateParams(attr)

	carrierContext, err := workbenchCarrierContext(p.ContextPatch, sessionID)
	if err != nil {
		return db.AgentTaskQueue{}, db.ChatSession{}, err
	}

	var task db.AgentTaskQueue
	var session db.ChatSession
	if err := s.runInTx(ctx, func(qtx *db.Queries) error {
		carrier, err := qtx.GetAgentForClaimUpdate(ctx, p.Agent.ID)
		if err != nil {
			return fmt.Errorf("reload workbench chat agent: %w", err)
		}
		if carrier.WorkspaceID != p.WorkspaceID {
			return ErrChatTaskAgentArchived
		}
		if carrier.ArchivedAt.Valid {
			return ErrChatTaskAgentArchived
		}
		if !carrier.RuntimeID.Valid {
			return ErrChatTaskAgentNoRuntime
		}

		createdSession, err := qtx.CreateWorkbenchChatSession(ctx, db.CreateWorkbenchChatSessionParams{
			WorkspaceID: p.WorkspaceID,
			AgentID:     carrier.ID,
			CreatorID:   p.InitiatorUserID,
			Title:       p.Title,
			RuntimeID:   carrier.RuntimeID,
			ID:          sessionID,
		})
		if err != nil {
			return fmt.Errorf("create workbench chat session: %w", err)
		}
		session = createdSession

		priority := int32(2)
		createdTask, err := qtx.CreateChatTask(ctx, db.CreateChatTaskParams{
			Context:              carrierContext,
			ID:                   p.TaskID,
			AgentID:              carrier.ID,
			RuntimeID:            carrier.RuntimeID,
			Priority:             priority,
			ChatSessionID:        createdSession.ID,
			InitiatorUserID:      p.InitiatorUserID,
			OriginatorUserID:     attr.UserID,
			AccountableUserID:    attr.AccountableUserID,
			ForceFreshSession:    pgtype.Bool{Bool: true, Valid: true},
			OriginatorSource:     attrSource,
			TriggerEvidenceKind:  attrEvidenceKind,
			TriggerEvidenceRefID: attrEvidenceRef,
			RequesterTimezone:    s.resolveRequesterTimezone(ctx, qtx, p.InitiatorUserID),
		})
		if err != nil {
			return fmt.Errorf("create workbench chat task: %w", err)
		}
		createdTask, err = qtx.SetChatTaskInputOwnerSelf(ctx, createdTask.ID)
		if err != nil {
			return fmt.Errorf("stamp workbench chat input owner: %w", err)
		}
		if _, err := qtx.CreateChatMessage(ctx, db.CreateChatMessageParams{
			ID:            dbid.NewV7(),
			ChatSessionID: createdSession.ID,
			Role:          "user",
			Content:       p.Prompt,
			TaskID:        chatInputOwnerID(createdTask),
			MessageKind:   pgtype.Text{String: protocol.ChatMessageKindMessage, Valid: true},
		}); err != nil {
			return fmt.Errorf("create workbench chat user message: %w", err)
		}
		if err := qtx.TouchChatSession(ctx, createdSession.ID); err != nil {
			return fmt.Errorf("touch workbench chat session: %w", err)
		}
		task = createdTask
		return nil
	}); err != nil {
		slog.Error("workbench chat turn enqueue failed",
			"task_id", util.UUIDToString(p.TaskID),
			"carrier_chat_session_id", util.UUIDToString(sessionID),
			"agent_id", util.UUIDToString(p.Agent.ID),
			"error", err,
		)
		return db.AgentTaskQueue{}, db.ChatSession{}, err
	}

	slog.Info("workbench assistant chat enqueued",
		"task_id", util.UUIDToString(task.ID),
		"carrier_chat_session_id", util.UUIDToString(session.ID),
		"agent_id", util.UUIDToString(task.AgentID),
	)
	s.RecordHumanDelegation(ctx, attr)
	s.NotifyTaskEnqueued(ctx, task)
	return task, session, nil
}

// workbenchCarrierContext wraps the workbench metadata patch in the standard
// chat task context envelope and stamps the carrier chat session id onto it.
func workbenchCarrierContext(patch []byte, sessionID pgtype.UUID) ([]byte, error) {
	var meta map[string]json.RawMessage
	if err := json.Unmarshal(patch, &meta); err != nil {
		return nil, fmt.Errorf("decode workbench context patch: %w", err)
	}
	if meta == nil {
		meta = map[string]json.RawMessage{}
	}
	carrierID, err := json.Marshal(util.UUIDToString(sessionID))
	if err != nil {
		return nil, err
	}
	meta["carrier_chat_session_id"] = carrierID
	workbenchJSON, err := json.Marshal(meta)
	if err != nil {
		return nil, err
	}
	return json.Marshal(struct {
		ChatInputActorType string          `json:"chat_input_actor_type"`
		Workbench          json.RawMessage `json:"workbench"`
	}{
		ChatInputActorType: "member",
		Workbench:          workbenchJSON,
	})
}

// IsWorkbenchCarrierTask reports whether a task row runs a workbench chat turn
// on a hidden carrier session, in which case the chat task service must skip
// visible chat outcomes, events, unread and resume-pointer updates.
func IsWorkbenchCarrierTask(task db.AgentTaskQueue) bool {
	return workbench.IsChatCarrierTaskContext(task.Context)
}

func workbenchRequestID(task db.AgentTaskQueue) string {
	if wb, ok := workbench.ParseTaskContext(task.Context); ok {
		return wb.RequestID
	}
	return ""
}
