package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
	"github.com/multica-ai/multica/server/internal/issueworkflow"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

// MULT-92 requirement flow endpoints:
//
//   POST /api/requirements/gate         — validate and record G2→G5 approvals,
//                                          recording the referenced document
//                                          revisions in the gate comment.
//   POST /api/requirements/direct-input — engineer direct input entry: creates a
//                                          project requirement issue with
//                                          defaults (轻量/研发, 来源 内部) and a
//                                          `## 来源追溯` section.
//
// Both endpoints are auth-only (RequireHumanActor) and check workspace
// membership themselves, the way the workbench assistant does, so a
// non-member gets a 403 rather than the workspace middleware's 404.

type propertyOptionConfig struct {
	Options []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"options"`
}

func propertyOptions(config []byte) (nameByID map[string]string, idByName map[string]string) {
	nameByID = map[string]string{}
	idByName = map[string]string{}
	if len(config) == 0 {
		return nameByID, idByName
	}
	var parsed propertyOptionConfig
	if err := json.Unmarshal(config, &parsed); err != nil {
		return nameByID, idByName
	}
	for _, option := range parsed.Options {
		nameByID[option.ID] = option.Name
		idByName[option.Name] = option.ID
	}
	return nameByID, idByName
}

func findProperty(definitions []db.IssueProperty, name string) *db.IssueProperty {
	for i := range definitions {
		if strings.TrimSpace(definitions[i].Name) == name && !definitions[i].ArchivedAt.Valid {
			return &definitions[i]
		}
	}
	return nil
}

// requirementTypeOf reads 需求类型 off an issue's property bag; missing or
// unknown values default to 标准 (MULT-92).
func requirementTypeOf(issue db.Issue, definitions []db.IssueProperty) (string, string) {
	requirementType := requirementmgmt.RequirementTypeStandard
	startPhase := requirementmgmt.DefaultStandardStartPhase
	values := map[string]json.RawMessage{}
	if len(issue.Properties) > 0 {
		_ = json.Unmarshal(issue.Properties, &values)
	}
	if def := findProperty(definitions, requirementmgmt.RequirementTypePropertyName); def != nil {
		nameByID, _ := propertyOptions(def.Config)
		var stored string
		if raw, ok := values[util.UUIDToString(def.ID)]; ok && json.Unmarshal(raw, &stored) == nil {
			switch nameByID[stored] {
			case requirementmgmt.RequirementTypeStandard:
				requirementType = requirementmgmt.RequirementTypeStandard
			case requirementmgmt.RequirementTypeLightweight:
				requirementType = requirementmgmt.RequirementTypeLightweight
			}
		}
	}
	if requirementType == requirementmgmt.RequirementTypeLightweight {
		startPhase = requirementmgmt.DefaultLightweightStartPhase
	}
	if def := findProperty(definitions, requirementmgmt.StartPhasePropertyName); def != nil {
		nameByID, _ := propertyOptions(def.Config)
		var stored string
		if raw, ok := values[util.UUIDToString(def.ID)]; ok && json.Unmarshal(raw, &stored) == nil {
			switch nameByID[stored] {
			case requirementmgmt.StartPhaseResearch, requirementmgmt.StartPhaseAnalysis, requirementmgmt.StartPhaseDevelopment:
				startPhase = nameByID[stored]
			}
		}
	}
	return requirementType, startPhase
}

// requirementLevelOf reads 需求层级 off an issue's property bag; missing or
// unknown values return empty string.
func requirementLevelOf(issue db.Issue, definitions []db.IssueProperty) string {
	values := map[string]json.RawMessage{}
	if len(issue.Properties) > 0 {
		_ = json.Unmarshal(issue.Properties, &values)
	}
	if def := findProperty(definitions, requirementmgmt.RequirementLevelPropertyName); def != nil {
		nameByID, _ := propertyOptions(def.Config)
		var stored string
		if raw, ok := values[util.UUIDToString(def.ID)]; ok && json.Unmarshal(raw, &stored) == nil {
			switch nameByID[stored] {
			case requirementmgmt.RequirementLevelLabel(requirementmgmt.LevelEpic):
				return requirementmgmt.LevelEpic
			case requirementmgmt.RequirementLevelLabel(requirementmgmt.LevelFeatureStory):
				return requirementmgmt.LevelFeatureStory
			case requirementmgmt.RequirementLevelLabel(requirementmgmt.LevelTask):
				return requirementmgmt.LevelTask
			}
		}
	}
	return ""
}

func issueHasLabel(labels []db.IssueLabel, name string) bool {
	for _, label := range labels {
		if strings.TrimSpace(label.Name) == name {
			return true
		}
	}
	return false
}

type requirementGateRequest struct {
	IssueID             string                            `json:"issueId"`
	GateID              string                            `json:"gateId"`
	Note                string                            `json:"note"`
	ArchitectureChanged bool                              `json:"architectureChanged"`
	Choices             []requirementmgmt.GateChoiceInput `json:"choices,omitempty"`
}

type recordedDocument struct {
	Kind     string `json:"kind"`
	DocID    string `json:"docId"`
	Title    string `json:"title"`
	Revision int64  `json:"revision"`
}

// RequirementGateDecision validates a standard requirement's G2–G5 approval
// against the root timeline and records the decision as a `/note` comment with
// the `pipeline:gate` marker plus the referenced document revisions.
func (h *Handler) RequirementGateDecision(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return
	}
	workspaceUUID, ok := parseUUIDOrBadRequest(w, h.resolveWorkspaceID(r), "workspace id")
	if !ok {
		return
	}
	if _, err := h.Queries.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID: userUUID, WorkspaceID: workspaceUUID,
	}); err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			slog.Warn("requirement gate: membership lookup failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
			return
		}
		writeError(w, http.StatusForbidden, "not a member of this workspace")
		return
	}

	var req requirementGateRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	issueID, ok := parseUUIDOrBadRequest(w, req.IssueID, "issueId")
	if !ok {
		return
	}
	issue, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
		ID: issueID, WorkspaceID: workspaceUUID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "issue not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load issue")
		return
	}
	if !h.requireProjectVisible(w, r, util.UUIDToString(workspaceUUID), issue.ProjectID, http.StatusNotFound, "issue not found") {
		return
	}

	labels, err := h.Queries.ListLabelsByIssue(r.Context(), db.ListLabelsByIssueParams{
		IssueID: issue.ID, WorkspaceID: workspaceUUID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load issue labels")
		return
	}
	if !issueHasLabel(labels, requirementmgmt.RequirementLabelName) {
		writeError(w, http.StatusBadRequest, "issue is not a requirement (missing 需求 label)")
		return
	}
	properties, err := h.Queries.ListIssueProperties(r.Context(), db.ListIssuePropertiesParams{
		WorkspaceID: workspaceUUID, IncludeArchived: true,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load requirement properties")
		return
	}
	requirementType, _ := requirementTypeOf(issue, properties)
	isDevGate := requirementmgmt.IsDevGate(req.GateID)
	if requirementType == requirementmgmt.RequirementTypeLightweight && !isDevGate && !requirementmgmt.AnalysisGateAllowed(requirementType, req.GateID) {
		writeError(w, http.StatusConflict, "轻量需求仅需一次合并设计确认，跳过其他分析确认")
		return
	}

	comments, err := h.Queries.ListCommentsForIssue(r.Context(), db.ListCommentsForIssueParams{
		IssueID: issue.ID, WorkspaceID: workspaceUUID, Limit: 500,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load issue timeline")
		return
	}
	contents := make([]string, 0, len(comments))
	for _, comment := range comments {
		contents = append(contents, comment.Content)
	}
	approved, artifacts := requirementmgmt.ReadFlowMarkers(contents)
	for _, passedGate := range approved {
		if passedGate != req.GateID {
			continue
		}
		gateTitle := requirementmgmt.GateTitle(req.GateID)
		if gateTitle == "" {
			gateTitle = req.GateID
		}
		problem := "门禁「" + gateTitle + "」已通过，不能重复签认"
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":     "requirement_gate_blocked",
			"error":    problem,
			"problems": []string{problem},
		})
		return
	}
	children, err := h.Queries.ListChildIssues(r.Context(), issue.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load requirement children")
		return
	}

	problems := []string{}
	knowledgeStatus := map[string]string{}
	knowledgeEntries := map[string]requirementmgmt.GateKnowledgeEntry{}
	materialIDs := map[string]bool{}
	var knowledgeCatalog *knowledgebase.Catalog
	knowledgeProjectTitle := ""
	report := requirementmgmt.AnalysisArtifacts(artifacts)
	decisions := requirementmgmt.ReadGateDecisions(contents)
	gateInput := requirementmgmt.GatePrecheckInput{
		RequirementType:     requirementType,
		GateID:              req.GateID,
		Description:         issue.Description.String,
		Comments:            contents,
		ApprovedGates:       approved,
		Artifacts:           artifacts,
		KnowledgeStatus:     knowledgeStatus,
		KnowledgeEntries:    knowledgeEntries,
		ArchitectureChanged: req.ArchitectureChanged,
	}
	if isDevGate {
		problems = append(problems, requirementmgmt.DevGateProblems(req.GateID, requirementType, approved)...)
		if req.GateID == requirementmgmt.GateGranularity && len(problems) == 0 {
			if len(children) == 0 {
				problems = append(problems, "粒度确认需要先完成需求拆分（至少一个子任务或合同任务）")
			}
		}
	} else {
		problems = append(problems, requirementmgmt.ChannelGateProblems(requirementType, req.GateID, approved)...)
		problems = append(problems, requirementmgmt.GateArtifactProblemsForType(requirementType, req.GateID, artifacts, req.ArchitectureChanged)...)
		if req.GateID == requirementmgmt.GateRange || req.GateID == requirementmgmt.GatePRD || req.GateID == requirementmgmt.GateDesign || req.GateID == requirementmgmt.GateContract {
			if issue.ProjectID.Valid {
				if project, err := h.Queries.GetProjectInWorkspace(r.Context(), db.GetProjectInWorkspaceParams{
					ID: issue.ProjectID, WorkspaceID: workspaceUUID,
				}); err == nil {
					knowledgeProjectTitle = project.Title
					if catalog, err := knowledgebase.LoadCatalog(r.Context(), h.Queries, workspaceUUID, util.UUIDToString(issue.ProjectID), project.Title); err == nil && catalog != nil {
						knowledgeCatalog = catalog
						for _, category := range catalog.Knowledge {
							for _, entry := range category.Entries {
								upper := strings.ToUpper(strings.TrimSpace(entry.ID))
								knowledgeStatus[upper] = entry.Status
								if upper != "" {
									knowledgeEntries[upper] = requirementmgmt.GateKnowledgeEntry{
										ID: entry.ID, Title: entry.Title, Status: entry.Status,
									}
								}
							}
						}
						for _, material := range catalog.Materials {
							if id := strings.ToUpper(strings.TrimSpace(material.MaterialID)); id != "" {
								materialIDs[id] = true
							}
						}
					} else if err != nil {
						slog.Warn("requirement gate: load knowledge base failed", append(logger.RequestAttrs(r), "error", err)...)
					}
				}
			}
			loadContent := func(artifact *requirementmgmt.RequirementArtifact) (string, string) {
				if artifact == nil {
					return "", ""
				}
				docID := strings.TrimSpace(artifact.DocID)
				if docID == "" {
					return "", ""
				}
				docUUID, parseErr := util.ParseUUID(docID)
				if parseErr != nil {
					return "", ""
				}
				doc, docErr := h.Queries.GetDoc(r.Context(), db.GetDocParams{ID: docUUID, WorkspaceID: workspaceUUID})
				if docErr != nil {
					return "", ""
				}
				return doc.Content, docID
			}
			if content, docID := loadContent(report.CurrentPRD); docID != "" {
				gateInput.PRDContent = content
				gateInput.PRDDocID = docID
			}
			if content, docID := loadContent(report.CurrentUED); docID != "" {
				gateInput.UEDContent = content
				gateInput.UEDDocID = docID
			}
		}
	}
	mergedDecisions := []requirementmgmt.GateDecision{}
	choiceProblems := []string{}
	for _, choice := range req.Choices {
		q, opt, currentProblems := requirementmgmt.ApplyGateDecisionInput(gateInput, req.GateID, choice.ItemID, choice.OptionID)
		if len(currentProblems) > 0 {
			choiceProblems = append(choiceProblems, currentProblems...)
			continue
		}
		mergedDecisions = append(mergedDecisions, requirementmgmt.GateDecision{
			GateID:    gateInput.GateID,
			ItemID:    q.ItemID,
			OptionID:  opt.ID,
			Label:     opt.Label,
			Question:  q.Question,
			ActorID:   util.UUIDToString(userUUID),
			CreatedAt: time.Now().UTC().Format(time.RFC3339),
		})
	}
	if len(choiceProblems) > 0 {
		problems = append(problems, choiceProblems...)
	}
	for _, decision := range mergedDecisions {
		decisions[decision.GateID+":"+decision.ItemID] = decision
	}
	effectiveContents := append(append([]string{}, contents...), requirementmgmt.DecisionDispositionComments(decisions)...)
	if req.GateID == requirementmgmt.GateRange {
		problems = append(problems, requirementmgmt.G2RangeProblems(issue.Description.String, effectiveContents, knowledgeStatus)...)
		problems = append(problems, requirementmgmt.G2SplitPackageProblems(issue.Description.String, contents, len(children))...)
	}
	if req.GateID == requirementmgmt.GateContract {
		problems = append(problems, requirementmgmt.G5KnowledgeProblems(issue.Description.String, effectiveContents, knowledgeStatus)...)
	}

	if req.GateID == requirementmgmt.GateAcceptance {
		if report.CurrentPRD == nil {
			problems = append(problems, "验收确认预检：需要已登记的 PRD 阶段文档以核对 GWT 覆盖")
		} else if docUUID, parseErr := util.ParseUUID(report.CurrentPRD.DocID); parseErr == nil {
			if doc, docErr := h.Queries.GetDoc(r.Context(), db.GetDocParams{ID: docUUID, WorkspaceID: workspaceUUID}); docErr == nil {
				tasks := []requirementmgmt.TaskCardTrace{}
				for _, child := range children {
					grandchildren, childErr := h.Queries.ListChildIssues(r.Context(), child.ID)
					if childErr != nil {
						continue
					}
					for _, task := range grandchildren {
						tasks = append(tasks, requirementmgmt.ParseTaskCardTrace(
							util.UUIDToString(task.ID), task.Title, task.Description.String,
						))
					}
				}
				entries := requirementmgmt.ParseGWTEntries(doc.Content)
				problems = append(problems, requirementmgmt.G8UncoveredGWTProblems(entries, tasks)...)
				problems = append(problems, requirementmgmt.TaskTraceProblems(requirementmgmt.TaskTraceInput{
					Tasks:           tasks,
					Entries:         entries,
					ContractVersion: requirementmgmt.ContractVersionFromPRD(doc.Content),
				})...)
			}
		}
	}
	kinds := []struct {
		label    string
		artifact *requirementmgmt.RequirementArtifact
	}{}
	switch req.GateID {
	case requirementmgmt.GatePRD:
		kinds = append(kinds, struct {
			label    string
			artifact *requirementmgmt.RequirementArtifact
		}{"PRD", report.CurrentPRD})
	case requirementmgmt.GateDesign:
		kinds = append(kinds,
			struct {
				label    string
				artifact *requirementmgmt.RequirementArtifact
			}{"PRD", report.CurrentPRD},
		)
		if requirementType != requirementmgmt.RequirementTypeLightweight {
			kinds = append(kinds,
				struct {
					label    string
					artifact *requirementmgmt.RequirementArtifact
				}{"UED", report.CurrentUED},
			)
		}
	case requirementmgmt.GateContract:
		kinds = append(kinds,
			struct {
				label    string
				artifact *requirementmgmt.RequirementArtifact
			}{"PRD", report.CurrentPRD},
			struct {
				label    string
				artifact *requirementmgmt.RequirementArtifact
			}{"UED", report.CurrentUED},
			struct {
				label    string
				artifact *requirementmgmt.RequirementArtifact
			}{"契约", report.CurrentContract},
		)
		if report.CurrentArch != nil {
			kinds = append(kinds, struct {
				label    string
				artifact *requirementmgmt.RequirementArtifact
			}{"4A 架构", report.CurrentArch})
		}
	}

	docs := make([]recordedDocument, 0, len(kinds))
	seenDocs := map[string]bool{}
	loadedDocs := map[string]*db.Doc{}
	var g4PRDDoc *db.Doc
	var g4UEDDoc *db.Doc
	var g5PRDDoc *db.Doc
	var g5UEDDoc *db.Doc
	var g5ContractDoc *db.Doc
	var g5ArchDoc *db.Doc
	for _, kind := range kinds {
		if kind.artifact == nil || kind.artifact.DocID == "" || seenDocs[kind.artifact.DocID] {
			continue
		}
		seenDocs[kind.artifact.DocID] = true
		docUUID, err := util.ParseUUID(kind.artifact.DocID)
		if err != nil {
			problems = append(problems, fmt.Sprintf("%s 文档链接无效：%s", kind.label, kind.artifact.DocID))
			continue
		}
		doc, err := h.Queries.GetDoc(r.Context(), db.GetDocParams{ID: docUUID, WorkspaceID: workspaceUUID})
		if err != nil {
			problems = append(problems, fmt.Sprintf("%s 文档不存在：%s", kind.label, kind.artifact.DocID))
			continue
		}
		if req.GateID == requirementmgmt.GatePRD && kind.label == "PRD" {
			problems = append(problems, requirementmgmt.G3PRDProblems(doc.Content, knowledgeStatus, materialIDs)...)
		}
		if req.GateID == requirementmgmt.GateDesign && requirementType == requirementmgmt.RequirementTypeLightweight && kind.label == "PRD" {
			problems = append(problems, requirementmgmt.LightweightDesignProblems(doc.Content)...)
		}
		if req.GateID == requirementmgmt.GateDesign {
			copied := doc
			switch kind.label {
			case "PRD":
				g4PRDDoc = &copied
			case "UED":
				g4UEDDoc = &copied
			}
		}
		kindKey := map[string]string{
			"PRD": "prd", "UED": "ued", "契约": "contract", "4A 架构": "architecture",
		}[kind.label]
		if kindKey != "" {
			copied := doc
			loadedDocs[kindKey] = &copied
		}
		if req.GateID == requirementmgmt.GateContract {
			copied := doc
			switch kind.label {
			case "PRD":
				g5PRDDoc = &copied
			case "UED":
				g5UEDDoc = &copied
			case "契约":
				g5ContractDoc = &copied
			case "4A 架构":
				g5ArchDoc = &copied
			}
		}
		docs = append(docs, recordedDocument{
			Kind: kind.label, DocID: kind.artifact.DocID, Title: doc.Title, Revision: doc.Revision,
		})
	}
	if req.GateID == requirementmgmt.GateDesign {
		if report.CurrentPRD == nil {
			problems = append(problems, "设计确认预检：需要已登记的 PRD 阶段文档")
		} else if g4PRDDoc != nil && g4UEDDoc != nil {
			problems = append(problems, requirementmgmt.G4UEDProblems(g4UEDDoc.Content, g4PRDDoc.Content, report.CurrentPRD.DocID, g4PRDDoc.Revision)...)
		}
	}
	if req.GateID == requirementmgmt.GateContract && report.CurrentPRD != nil && report.CurrentUED != nil && report.CurrentContract != nil && g5PRDDoc != nil && g5UEDDoc != nil && g5ContractDoc != nil {
		archContent := ""
		if g5ArchDoc != nil {
			archContent = g5ArchDoc.Content
		}
		problems = append(problems, requirementmgmt.G5ContractProblems(requirementmgmt.G5ContractInput{
			PRDContent:          g5PRDDoc.Content,
			UEDContent:          g5UEDDoc.Content,
			ContractContent:     g5ContractDoc.Content,
			ArchitectureContent: archContent,
			PRDDocID:            report.CurrentPRD.DocID,
			PRDRevision:         g5PRDDoc.Revision,
			UEDDocID:            report.CurrentUED.DocID,
			UEDRevision:         g5UEDDoc.Revision,
			ArchitectureChanged: req.ArchitectureChanged,
		})...)
	}

	if req.GateID == requirementmgmt.GatePRD || req.GateID == requirementmgmt.GateDesign || req.GateID == requirementmgmt.GateContract {
		currentDocIDs := map[string]string{}
		currentRevisions := map[string]int64{}
		for kindKey, doc := range loadedDocs {
			docID := util.UUIDToString(doc.ID)
			currentDocIDs[kindKey] = docID
			currentRevisions[docID] = doc.Revision
		}
		if knowledgeCatalog != nil {
			for _, category := range knowledgeCatalog.Knowledge {
				for _, summary := range category.Documents {
					currentRevisions[summary.ID] = summary.Revision
				}
			}
		}
		revisedKnowledge := map[string]string{}
		if knowledgeCatalog != nil && knowledgeProjectTitle != "" && issue.ProjectID.Valid {
			if changes, err := knowledgebase.LoadChanges(r.Context(), h.Queries, workspaceUUID, util.UUIDToString(issue.ProjectID), knowledgeProjectTitle); err == nil && changes != nil {
				for id, change := range changes.Entries {
					if change.Change != "revised" {
						continue
					}
					revisedKnowledge[strings.ToUpper(strings.TrimSpace(id))] = fmt.Sprintf(
						"知识条目 %s 已修订（%s revision %d）", id, change.DocID, change.Revision,
					)
				}
			}
		}
		if req.GateID == requirementmgmt.GatePRD || req.GateID == requirementmgmt.GateDesign {
			if prdDoc := loadedDocs["prd"]; prdDoc != nil {
				problems = append(problems, requirementmgmt.UpstreamStaleProblems("prd", prdDoc.Content, currentDocIDs, currentRevisions)...)
				problems = append(problems, requirementmgmt.KnowledgeRevisionStaleProblems("prd", prdDoc.Content, revisedKnowledge)...)
			}
		}
		if req.GateID == requirementmgmt.GateContract {
			for _, kindKey := range []string{"prd", "ued", "contract", "architecture"} {
				doc := loadedDocs[kindKey]
				if doc == nil {
					continue
				}
				problems = append(problems, requirementmgmt.UpstreamStaleProblems(kindKey, doc.Content, currentDocIDs, currentRevisions)...)
				if kindKey == "prd" {
					problems = append(problems, requirementmgmt.KnowledgeRevisionStaleProblems("prd", doc.Content, revisedKnowledge)...)
				}
			}
		}
	}

	problems = append(problems, requirementmgmt.GateDecisionProblems(gateInput, decisions)...)

	if len(problems) > 0 {
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":     "requirement_gate_blocked",
			"error":    strings.Join(problems, "；"),
			"problems": problems,
		})
		return
	}

	appliedDecisions := make([]map[string]any, 0)
	decisionLines := []string{}
	decisionKeys := make([]string, 0)
	for key, decision := range decisions {
		if decision.GateID == req.GateID {
			decisionKeys = append(decisionKeys, key)
		}
	}
	sort.Strings(decisionKeys)
	questionByID := map[string]requirementmgmt.GateQuestion{}
	for _, question := range requirementmgmt.GateQuestions(gateInput) {
		questionByID[question.ItemID] = question
	}
	for _, key := range decisionKeys {
		decision := decisions[key]
		question, hasQuestion := questionByID[decision.ItemID]
		questionText := strings.TrimSpace(decision.Question)
		if hasQuestion {
			questionText = question.Question
		}
		label := strings.TrimSpace(decision.Label)
		if hasQuestion {
			for _, option := range question.Options {
				if option.ID == decision.OptionID {
					label = option.Label
					break
				}
			}
		}
		if label == "" {
			if decision.OptionID == requirementmgmt.GateDecisionAckOptionID {
				label = "已核对"
			} else {
				label = decision.OptionID
			}
		}
		appliedDecisions = append(appliedDecisions, map[string]any{
			"itemId":   decision.ItemID,
			"question": questionText,
			"optionId": decision.OptionID,
			"label":    label,
		})
		if questionText != "" {
			decisionLines = append(decisionLines, fmt.Sprintf("- %s → %s", questionText, label))
		}
	}

	title, isDev := requirementmgmt.DevGateTitle(req.GateID)
	if !isDev {
		title = map[string]string{
			requirementmgmt.GateRange:    "范围确认",
			requirementmgmt.GatePRD:      "PRD 确认",
			requirementmgmt.GateDesign:   "设计确认",
			requirementmgmt.GateContract: "契约确认",
		}[req.GateID]
	}
	lines := []string{
		"/note",
		"<!-- pipeline:gate gate=" + req.GateID + " -->",
		"",
		"人工门禁「" + title + "」已通过。",
	}
	if strings.TrimSpace(req.Note) != "" {
		lines = append(lines, "", strings.TrimSpace(req.Note))
	}
	if len(decisionLines) > 0 {
		lines = append(lines, "", "已确认项：")
		lines = append(lines, decisionLines...)
	}
	if len(docs) > 0 {
		lines = append(lines, "", "依据文档：")
		for _, doc := range docs {
			lines = append(lines, fmt.Sprintf("- %s：《%s》（%s）revision=%d", doc.Kind, doc.Title, doc.DocID, doc.Revision))
		}
	}
	content := strings.Join(lines, "\n")
	if _, err := h.Queries.CreateComment(r.Context(), db.CreateCommentParams{
		ID:          dbid.NewV7(),
		IssueID:     issue.ID,
		WorkspaceID: workspaceUUID,
		AuthorType:  "member",
		AuthorID:    userUUID,
		Content:     content,
		Type:        "comment",
	}); err != nil {
		slog.Warn("requirement gate: create comment failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to record gate approval")
		return
	}
	approved = append(approved, req.GateID)
	rootLevel := requirementLevelOf(issue, properties)
	if rootLevel == "" {
		rootLevel = requirementmgmt.LevelEpic
	}
	syncChildren := make([]requirementmgmt.GateSyncNode, 0, len(children))
	for _, child := range children {
		level := requirementLevelOf(child, properties)
		if level == "" {
			level = requirementmgmt.LevelFeatureStory
		}
		syncChildren = append(syncChildren, requirementmgmt.GateSyncNode{ID: util.UUIDToString(child.ID), Level: level})
	}
	statusSync := []map[string]string{}
	for _, write := range requirementmgmt.PlanGateSync(requirementType, req.GateID, requirementmgmt.GateSyncNode{ID: util.UUIDToString(issue.ID), Level: rootLevel}, syncChildren) {
		targetUUID, parseErr := util.ParseUUID(write.ID)
		if parseErr != nil {
			continue
		}
		if _, updateErr := h.Queries.UpdateIssueStatus(r.Context(), db.UpdateIssueStatusParams{
			ID: targetUUID, Status: write.Status, WorkspaceID: workspaceUUID,
		}); updateErr != nil {
			slog.Warn("requirement gate: status sync failed", append(logger.RequestAttrs(r), "issue_id", write.ID, "status", write.Status, "error", updateErr)...)
			continue
		}
		statusSync = append(statusSync, map[string]string{"issueId": write.ID, "status": write.Status})
	}
	sort.SliceStable(docs, func(i, j int) bool { return docs[i].Kind < docs[j].Kind })
	writeJSON(w, http.StatusOK, map[string]any{
		"issueId":           util.UUIDToString(issue.ID),
		"gateId":            req.GateID,
		"gateTitle":         title,
		"approvedGates":     approved,
		"recordedDocuments": docs,
		"decisions":         appliedDecisions,
		"statusSync":        statusSync,
		"comment":           content,
	})
}

type requirementDirectInputRequest struct {
	ProjectID       string `json:"projectId"`
	Title           string `json:"title"`
	Description     string `json:"description"`
	RequirementType string `json:"requirementType"`
	StartPhase      string `json:"startPhase"`
	Priority        string `json:"priority"`
	TargetVersion   string `json:"targetVersion"`
	OperatorName    string `json:"operatorName"`
}

// RequirementDirectInput is the 工程师直接输入 entry of the dev workbench: it
// creates the current project's requirement issue as 轻量 by default
// (起始阶段 研发), records 来源=内部 plus a `## 来源追溯` section naming the
// inputter, and files the issue on the matching start column (轻量 → station_6,
// 标准 → station_1).
func (h *Handler) RequirementDirectInput(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return
	}
	workspaceID := h.resolveWorkspaceID(r)
	workspaceUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	if _, err := h.Queries.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID: userUUID, WorkspaceID: workspaceUUID,
	}); err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
			return
		}
		writeError(w, http.StatusForbidden, "not a member of this workspace")
		return
	}

	var req requirementDirectInputRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	if req.Title == "" {
		writeError(w, http.StatusBadRequest, "title is required")
		return
	}
	projectUUID, ok := parseUUIDOrBadRequest(w, req.ProjectID, "projectId")
	if !ok {
		return
	}
	project, err := h.Queries.GetProjectInWorkspace(r.Context(), db.GetProjectInWorkspaceParams{
		ID: projectUUID, WorkspaceID: workspaceUUID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusBadRequest, "project not found in this workspace")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load project")
		return
	}
	if !h.requireProjectVisible(w, r, workspaceID, projectUUID, http.StatusBadRequest, "project not found in this workspace") {
		return
	}
	if project.ArchivedAt.Valid {
		writeError(w, http.StatusConflict, "project is archived; restore it before adding requirements")
		return
	}

	requirementType := strings.TrimSpace(req.RequirementType)
	if requirementType == "" {
		requirementType = requirementmgmt.RequirementTypeLightweight
	}
	if requirementType != requirementmgmt.RequirementTypeStandard && requirementType != requirementmgmt.RequirementTypeLightweight {
		writeError(w, http.StatusBadRequest, "requirementType must be 标准 or 轻量")
		return
	}
	startPhase := strings.TrimSpace(req.StartPhase)
	if startPhase == "" {
		if requirementType == requirementmgmt.RequirementTypeLightweight {
			startPhase = requirementmgmt.DefaultLightweightStartPhase
		} else {
			startPhase = requirementmgmt.DefaultStandardStartPhase
		}
	}
	if startPhase != requirementmgmt.StartPhaseResearch && startPhase != requirementmgmt.StartPhaseAnalysis && startPhase != requirementmgmt.StartPhaseDevelopment {
		writeError(w, http.StatusBadRequest, "startPhase must be 调研, 分析 or 研发")
		return
	}

	workflow, _, err := issueworkflow.ForProject(r.Context(), h.Queries, workspaceUUID, projectUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to resolve project workflow")
		return
	}
	var hasStartColumn func(string) bool
	defaultStatus := ""
	if workflow != nil {
		defaultStatus = workflow.DefaultStatus()
		if workflow.Limits() {
			hasStartColumn = workflow.Has
		}
	}
	statusKey := requirementmgmt.DirectInputStartStatus(requirementType, hasStartColumn, defaultStatus)
	if workflow != nil && workflow.Limits() && !workflow.Has(statusKey) {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("project workflow %q has no start column %s", workflow.Name, statusKey))
		return
	}

	labels, err := h.Queries.ListLabels(r.Context(), db.ListLabelsParams{
		WorkspaceID: workspaceUUID, ResourceType: "issue",
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load workspace labels")
		return
	}
	labelIDs := []pgtype.UUID{}
	for _, label := range labels {
		if label.Name == requirementmgmt.RequirementLabelName || label.Name == "来源:内部" {
			labelIDs = append(labelIDs, label.ID)
		}
	}

	definitions, err := h.Queries.ListIssueProperties(r.Context(), db.ListIssuePropertiesParams{
		WorkspaceID: workspaceUUID, IncludeArchived: false,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load workspace properties")
		return
	}
	properties := map[pgtype.UUID]json.RawMessage{}
	putOption := func(propertyName, optionName string) {
		def := findProperty(definitions, propertyName)
		if def == nil {
			return
		}
		_, idByName := propertyOptions(def.Config)
		if optionID, ok := idByName[optionName]; ok && optionID != "" {
			encoded, _ := json.Marshal(optionID)
			properties[def.ID] = encoded
		}
	}
	putOption(requirementmgmt.PropertyTypeName, "需求")
	putOption(requirementmgmt.PropertySourceName, "内部")
	putOption(requirementmgmt.RequirementTypePropertyName, requirementType)
	putOption(requirementmgmt.StartPhasePropertyName, startPhase)
	if version := strings.TrimSpace(req.TargetVersion); version != "" {
		if def := findProperty(definitions, requirementmgmt.PropertyTargetVersionName); def != nil {
			encoded, _ := json.Marshal(version)
			properties[def.ID] = encoded
		}
	}

	operator := strings.TrimSpace(req.OperatorName)
	if operator == "" {
		operator = "工程师直接输入"
	}
	trace := requirementmgmt.SourceTraceInput{
		Source:        "内部",
		DirectInputBy: operator,
	}
	if version := strings.TrimSpace(req.TargetVersion); version != "" {
		trace.Note = "目标版本：" + version
	}
	description := requirementmgmt.WithSourceTrace(req.Description, trace)
	priority := strings.TrimSpace(req.Priority)
	if priority == "" {
		priority = "none"
	}
	if !validateIssueEnum(w, "priority", priority, validIssuePriorities) {
		return
	}

	creatorType, actualCreatorID := h.resolveActor(r, userID, workspaceID)
	res, err := h.IssueService.Create(r.Context(), service.IssueCreateParams{
		WorkspaceID: workspaceUUID,
		Title:       req.Title,
		Description: pgtype.Text{String: description, Valid: true},
		Status:      statusKey,
		Priority:    priority,
		CreatorType: creatorType,
		CreatorID:   parseUUID(actualCreatorID),
		ProjectID:   projectUUID,
		LabelIDs:    labelIDs,
		Properties:  properties,
	}, service.IssueCreateOpts{
		ActorID: actualCreatorID,
	})
	if err != nil {
		if writeIfFieldTooLong(w, err) {
			return
		}
		if writeIssueCreatePropertyError(w, err) {
			return
		}
		if errors.Is(err, service.ErrIssueStatusUnavailable) {
			writeError(w, http.StatusConflict, "target status is unavailable")
			return
		}
		if errors.Is(err, service.ErrProjectArchived) {
			writeError(w, http.StatusConflict, "project is archived; restore it before adding requirements")
			return
		}
		slog.Warn("requirement direct input failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to create requirement")
		return
	}
	prefix := h.getIssuePrefix(r.Context(), workspaceUUID)
	resp := issueToResponse(res.Issue, prefix)
	h.fillStatusCategory(r.Context(), workspaceUUID, projectaccess.Hidden{}, &resp)
	writeJSON(w, http.StatusCreated, map[string]any{
		"issue":           resp,
		"requirementType": requirementType,
		"startPhase":      startPhase,
		"source":          "内部",
		"sourceTrace":     requirementmgmt.ParseSourceTrace(description),
		"projectId":       util.UUIDToString(projectUUID),
		"createdAt":       res.Issue.CreatedAt.Time.UTC().Format(time.RFC3339),
	})
}
