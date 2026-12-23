package workbench

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// directQuestionMaxCompletionTokens bounds one server-side fallback answer
// for a question or analysis step. The reply is a short JSON object.
const directQuestionMaxCompletionTokens int64 = 3000

// serveOutdatedFallback answers an assistant request through the server-side
// model when the workspace assistant runtime predates workbench assistant
// support. Every intent shares the same fixed prompts, context projection and
// output validation as the agent queue path; only the execution moves from a
// queued agent task to a direct model call.
func (e Endpoint) serveOutdatedFallback(w http.ResponseWriter, r *http.Request, request Request, actor Actor) {
	switch request.Intent {
	case IntentGapQuestions:
		if !e.projectVisible(w, r, request, actor) {
			return
		}
		step, ok := e.directGapQuestionsStep(r.Context(), w, request, actor)
		if !ok {
			return
		}
		writeJSON(w, http.StatusOK, e.renderReply(TaskContext{ResponseMode: ModeGapExplicit}, []parsedStep{step}))
	case IntentExtractDrafts:
		if !e.projectVisible(w, r, request, actor) {
			return
		}
		step, ok := e.directDraftStep(r.Context(), w, request, actor)
		if !ok {
			return
		}
		writeJSON(w, http.StatusOK, e.renderReply(TaskContext{ResponseMode: ModeDraftsIntent}, []parsedStep{step}))
	case IntentAuto:
		e.writeDirectAutoIntent(w, r, request, actor)
	case IntentSpecDraft:
		e.writeDirectSpecDraft(w, r, request, actor)
	case IntentImportResources:
		// Reading project resources needs the daemon-side agent; the direct
		// model has no filesystem or repository access.
		writeJSON(w, http.StatusOK, unavailableReplyFor(ReasonAssistantRuntimeOutdated))
	default:
		if request.issue.Valid {
			step, ok := e.directIssueQuestionStep(r.Context(), w, r, request, actor)
			if !ok {
				return
			}
			tc := TaskContext{ResponseMode: ModeIssue, Analysis: request.StageID == analysisStageID}
			writeJSON(w, http.StatusOK, e.renderReply(tc, []parsedStep{step}))
			return
		}
		if !e.projectVisible(w, r, request, actor) {
			return
		}
		step, ok := e.directProjectQuestionStep(r.Context(), w, request, actor)
		if !ok {
			return
		}
		writeJSON(w, http.StatusOK, e.renderReply(TaskContext{ResponseMode: ModeProjectQuestion}, []parsedStep{step}))
	}
}

func (e Endpoint) projectVisible(w http.ResponseWriter, r *http.Request, request Request, actor Actor) bool {
	if e.ProjectGuard == nil {
		return true
	}
	return e.ProjectGuard(w, r, util.UUIDToString(actor.WorkspaceID), request.project)
}

func (e Endpoint) directDraftStep(ctx context.Context, w http.ResponseWriter, request Request, actor Actor) (parsedStep, bool) {
	prep, err := e.prepareDrafts(ctx, actor.WorkspaceID, request.project, request.materialIDs)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the project knowledge base")
		return parsedStep{}, false
	}
	outcome, err := e.extractDraftsFromPrep(ctx, prep)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the project knowledge base")
		return parsedStep{}, false
	}
	step := parsedStep{step: StepDrafts}
	if !outcome.available {
		step.reason = outcome.reason
		return step, true
	}
	entries := outcome.entries
	if entries == nil {
		entries = []draftItem{}
	}
	step.available = true
	step.entries = entries
	return step, true
}

func (e Endpoint) directGapQuestionsStep(ctx context.Context, w http.ResponseWriter, request Request, actor Actor) (parsedStep, bool) {
	prep, err := loadGapPrep(ctx, e.Store, actor.WorkspaceID, request.project, request.materialIDs)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the project knowledge base")
		return parsedStep{}, false
	}
	step := parsedStep{step: StepGapQuestions}
	if !prep.gapCtx.hasUsableMaterial() {
		step.available = true
		step.questions = []gapQuestionItem{}
		return step, true
	}
	raw, err := e.Model.GenerateJSON(ctx, assistantModel, gapSystemPrompt, prep.prompt(), 0, maxGapCompletionTokens)
	if err != nil {
		step.reason = modelFailureReason(err, ctx)
		return step, true
	}
	questions, ok := prep.parse(raw)
	if !ok {
		step.reason = reasonBadModelOutput
		return step, true
	}
	step.available = true
	step.questions = questions
	return step, true
}

func (e Endpoint) directProjectQuestionStep(ctx context.Context, w http.ResponseWriter, request Request, actor Actor) (parsedStep, bool) {
	project, err := e.Store.GetProjectInWorkspace(ctx, db.GetProjectInWorkspaceParams{
		ID:          request.project,
		WorkspaceID: actor.WorkspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeProjectLookupError(w, errProjectNotFound, "failed to read the workbench context")
			return parsedStep{}, false
		}
		slog.Warn("workbench assistant project lookup failed", "project_id", request.ProjectID, "error", err)
		writeProjectLookupError(w, err, "failed to read the workbench context")
		return parsedStep{}, false
	}
	facts, err := loadProjectFacts(ctx, e.Store, actor.WorkspaceID, request.project, project.Title, request.StageID, request.materialIDs)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the workbench context")
		return parsedStep{}, false
	}
	step := parsedStep{step: StepProjectQuestion}
	raw, err := e.Model.GenerateJSON(ctx, assistantModel, projectSystemPromptForStage(request.StageID), facts.prompt(request.Message), 0, directQuestionMaxCompletionTokens)
	if err != nil {
		step.reason = modelFailureReason(err, ctx)
		return step, true
	}
	parsed, ok := parseProjectReply(raw, facts)
	if !ok {
		step.reason = reasonBadModelOutput
		return step, true
	}
	step.available = true
	step.reply = parsed.Reply
	_, truncation := facts.promptWithInfo(request.Message)
	availableMaterials := facts.materialContextItems(request.Message)
	usedIDs := materialCitationIDs(parsed.Citations)
	if parsed.Grounded {
		usedIDs = append(usedIDs, materialIDsReferencedInText([]string{parsed.Reply}, availableMaterials)...)
	}
	usage := buildMaterialUsage(availableMaterials, usedIDs, truncation.truncated, truncation.notes)
	step.projectText = &projectAvailableReply{
		Available:          true,
		Reply:              parsed.Reply,
		Grounded:           parsed.Grounded,
		Citations:          parsed.Citations,
		SuggestedQuestions: parsed.SuggestedQuestions,
		MaterialUsage:      &usage,
	}
	return step, true
}

func (e Endpoint) directIssueQuestionStep(ctx context.Context, w http.ResponseWriter, r *http.Request, request Request, actor Actor) (parsedStep, bool) {
	facts, err := loadFacts(ctx, e.Store, actor.WorkspaceID, request.issue, request.StageID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "issue not found")
			return parsedStep{}, false
		}
		slog.Warn("workbench assistant context failed", "issue_id", request.IssueID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to read the workbench context")
		return parsedStep{}, false
	}
	if e.ProjectGuard != nil && facts.projectID.Valid {
		if !e.ProjectGuard(w, r, util.UUIDToString(actor.WorkspaceID), facts.projectID) {
			return parsedStep{}, false
		}
	}
	if request.project.Valid && facts.projectID.Valid && request.project != facts.projectID {
		writeError(w, http.StatusNotFound, "issue not found")
		return parsedStep{}, false
	}
	step := parsedStep{step: StepQuestion}
	isAnalysis := request.StageID == analysisStageID
	system := systemPrompt
	userPrompt := facts.prompt(request.Message)
	var analysis analysisFacts
	if isAnalysis {
		loaded, err := loadAnalysisFacts(ctx, e.Store, actor.WorkspaceID, facts, facts.commentContents, request.materialIDs)
		if err != nil {
			slog.Warn("workbench assistant analysis context failed", "issue_id", request.IssueID, "error", err)
			writeError(w, http.StatusInternalServerError, "failed to read the workbench context")
			return parsedStep{}, false
		}
		analysis = loaded
		system = analysisSystemPrompt
		userPrompt = analysis.prompt(request.Message)
	}
	raw, err := e.Model.GenerateJSON(ctx, assistantModel, system, userPrompt, 0, directQuestionMaxCompletionTokens)
	if err != nil {
		step.reason = modelFailureReason(err, ctx)
		return step, true
	}
	reply, ok := parseModelReply(raw)
	if !ok {
		step.reason = reasonBadModelOutput
		return step, true
	}
	step.available = true
	step.reply = reply
	if isAnalysis {
		_, truncation := analysis.promptWithInfo(request.Message)
		extras := parseAnalysisExtras(raw, analysis, request.Message, truncation)
		extras.SplitSuggestions, extras.SplitProblems = validateSplitSuggestions(analysis, extras.SplitSuggestions)
		step.extras = extras
	}
	return step, true
}

func (e Endpoint) writeDirectAutoIntent(w http.ResponseWriter, r *http.Request, request Request, actor Actor) {
	if !e.projectVisible(w, r, request, actor) {
		return
	}
	ctx := r.Context()
	steps, ok := ruleIntentSteps(request.Message)
	if !ok || len(steps) == 0 {
		steps = []intentStep{{Intent: IntentQuestion}}
	}
	if len(steps) > maxAssistantSteps {
		steps = steps[:maxAssistantSteps]
	}
	parsed := make([]parsedStep, 0, len(steps))
	for _, step := range steps {
		var result parsedStep
		var ok bool
		switch step.Intent {
		case IntentExtractDrafts:
			result, ok = e.directDraftStep(ctx, w, request, actor)
		case IntentGapQuestions:
			result, ok = e.directGapQuestionsStep(ctx, w, request, actor)
		default:
			result, ok = e.directProjectQuestionStep(ctx, w, request, actor)
		}
		if !ok {
			return
		}
		parsed = append(parsed, result)
	}
	mode := ModeAutoMulti
	if len(parsed) == 1 {
		switch parsed[0].step {
		case StepProjectQuestion:
			mode = ModeProjectQuestion
		case StepGapQuestions:
			mode = ModeAutoSingleGap
		case StepDrafts:
			mode = ModeAutoSingleDrafts
		}
	}
	writeJSON(w, http.StatusOK, e.renderReply(TaskContext{ResponseMode: mode}, parsed))
}

func (e Endpoint) writeDirectSpecDraft(w http.ResponseWriter, r *http.Request, request Request, actor Actor) {
	if !e.projectVisible(w, r, request, actor) {
		return
	}
	ctx := r.Context()
	facts, err := e.loadSpecDraftFacts(ctx, request.project, request.issue, request.RequirementID, request.DraftKind, actor)
	if err != nil {
		if errors.Is(err, errSpecPRDMissing) {
			writeJSON(w, http.StatusOK, unavailableReplyFor(reasonSpecUpstreamMissing))
			return
		}
		writeProjectLookupError(w, err, "failed to read the project knowledge base")
		return
	}
	system := specPrdSystemPrompt
	promptText := facts.prdPrompt()
	if request.DraftKind == DraftKindUED {
		system = specUedSystemPrompt
		promptText = facts.uedPrompt()
	}
	raw, err := e.Model.GenerateJSON(ctx, assistantModel, system, promptText, 0, specDraftMaxCompletionTokens)
	if err != nil {
		writeJSON(w, http.StatusOK, unavailableReplyFor(modelFailureReason(err, ctx)))
		return
	}
	outcome := parseSpecPrdReply(raw, facts)
	if request.DraftKind == DraftKindUED {
		outcome = parseSpecUedReply(raw, facts)
	}
	if !outcome.available {
		writeJSON(w, http.StatusOK, unavailableReplyFor(outcome.reason))
		return
	}
	writeJSON(w, http.StatusOK, specDraftAvailableReply{
		Available: true,
		Kind:      request.DraftKind,
		Body:      outcome.body,
		Citations: outcome.citations,
		Pending:   outcome.pending,
	})
}
