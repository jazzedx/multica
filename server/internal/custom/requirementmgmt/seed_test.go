package requirementmgmt

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

var errBoom = errors.New("boom")

func newUUID() pgtype.UUID {
	return pgtype.UUID{Bytes: uuid.New(), Valid: true}
}

func uuidText(u pgtype.UUID) string {
	return uuid.UUID(u.Bytes).String()
}

// fakeStore is an in-memory stand-in for the generated query set: it keeps the
// rows Ensure reads and writes and mints ids the way the database does.
type fakeStore struct {
	properties []db.IssueProperty
	labels     []db.IssueLabel
	folders    []db.DocFolder
	docs       []db.Doc
	versions   []db.DocVersion
	revisions  []db.InsertDocRevisionParams
	views      []db.IssueView
	locks      int
	failOn     string
}

func (f *fakeStore) fail(method string) error {
	if f.failOn == method {
		return errBoom
	}
	return nil
}

func (f *fakeStore) LockDocTree(_ context.Context, _ pgtype.UUID) error {
	if err := f.fail("LockDocTree"); err != nil {
		return err
	}
	f.locks++
	return nil
}

func (f *fakeStore) ListIssueProperties(_ context.Context, arg db.ListIssuePropertiesParams) ([]db.IssueProperty, error) {
	if err := f.fail("ListIssueProperties"); err != nil {
		return nil, err
	}
	out := []db.IssueProperty{}
	for _, p := range f.properties {
		if !arg.IncludeArchived && p.ArchivedAt.Valid {
			continue
		}
		out = append(out, p)
	}
	return out, nil
}

func (f *fakeStore) CreateIssueProperty(_ context.Context, arg db.CreateIssuePropertyParams) (db.IssueProperty, error) {
	if err := f.fail("CreateIssueProperty"); err != nil {
		return db.IssueProperty{}, err
	}
	p := db.IssueProperty{
		ID:          newUUID(),
		WorkspaceID: arg.WorkspaceID,
		Name:        arg.Name,
		Type:        arg.Type,
		Description: arg.Description,
		Icon:        arg.Icon,
		Config:      arg.Config,
		Position:    float64(len(f.properties) + 1),
	}
	f.properties = append(f.properties, p)
	return p, nil
}

func (f *fakeStore) ListLabels(_ context.Context, arg db.ListLabelsParams) ([]db.ListLabelsRow, error) {
	if err := f.fail("ListLabels"); err != nil {
		return nil, err
	}
	out := []db.ListLabelsRow{}
	for _, l := range f.labels {
		if l.ResourceType != arg.ResourceType {
			continue
		}
		out = append(out, db.ListLabelsRow{
			ID:           l.ID,
			WorkspaceID:  l.WorkspaceID,
			Name:         l.Name,
			Color:        l.Color,
			ResourceType: l.ResourceType,
			Description:  l.Description,
		})
	}
	return out, nil
}

func (f *fakeStore) CreateLabel(_ context.Context, arg db.CreateLabelParams) (db.IssueLabel, error) {
	if err := f.fail("CreateLabel"); err != nil {
		return db.IssueLabel{}, err
	}
	l := db.IssueLabel{
		ID:           newUUID(),
		WorkspaceID:  arg.WorkspaceID,
		ResourceType: arg.ResourceType,
		Name:         arg.Name,
		Description:  arg.Description,
		Color:        arg.Color,
	}
	f.labels = append(f.labels, l)
	return l, nil
}

func (f *fakeStore) ListDocFolders(_ context.Context, _ pgtype.UUID) ([]db.DocFolder, error) {
	if err := f.fail("ListDocFolders"); err != nil {
		return nil, err
	}
	return append([]db.DocFolder{}, f.folders...), nil
}

func (f *fakeStore) CreateDocFolder(_ context.Context, arg db.CreateDocFolderParams) (db.DocFolder, error) {
	if err := f.fail("CreateDocFolder"); err != nil {
		return db.DocFolder{}, err
	}
	folder := db.DocFolder{
		ID:            newUUID(),
		WorkspaceID:   arg.WorkspaceID,
		ParentID:      arg.ParentID,
		Title:         arg.Title,
		CreatedByType: arg.CreatedByType,
		CreatedByID:   arg.CreatedByID,
	}
	f.folders = append(f.folders, folder)
	return folder, nil
}

func (f *fakeStore) ListDocs(_ context.Context, _ pgtype.UUID) ([]db.ListDocsRow, error) {
	if err := f.fail("ListDocs"); err != nil {
		return nil, err
	}
	out := []db.ListDocsRow{}
	for _, d := range f.docs {
		out = append(out, db.ListDocsRow{
			ID:           d.ID,
			WorkspaceID:  d.WorkspaceID,
			FolderID:     d.FolderID,
			Title:        d.Title,
			Revision:     d.Revision,
			VersionCount: d.VersionCount,
		})
	}
	return out, nil
}

func (f *fakeStore) CreateDoc(_ context.Context, arg db.CreateDocParams) (db.Doc, error) {
	if err := f.fail("CreateDoc"); err != nil {
		return db.Doc{}, err
	}
	d := db.Doc{
		ID:            newUUID(),
		WorkspaceID:   arg.WorkspaceID,
		FolderID:      arg.FolderID,
		Title:         arg.Title,
		Content:       arg.Content,
		Revision:      1,
		VersionCount:  1,
		CreatedByType: arg.AuthorType,
		CreatedByID:   arg.AuthorID,
		UpdatedByType: arg.AuthorType,
		UpdatedByID:   arg.AuthorID,
	}
	f.docs = append(f.docs, d)
	return d, nil
}

func (f *fakeStore) InsertDocVersion(_ context.Context, arg db.InsertDocVersionParams) (db.DocVersion, error) {
	if err := f.fail("InsertDocVersion"); err != nil {
		return db.DocVersion{}, err
	}
	v := db.DocVersion{
		DocID:        arg.DocID,
		WorkspaceID:  arg.WorkspaceID,
		Number:       arg.Number,
		Title:        arg.Title,
		Content:      arg.Content,
		AuthorType:   arg.AuthorType,
		AuthorID:     arg.AuthorID,
		Message:      arg.Message,
		Action:       arg.Action,
		Contributors: arg.Contributors,
	}
	f.versions = append(f.versions, v)
	return v, nil
}

func (f *fakeStore) InsertDocRevision(_ context.Context, arg db.InsertDocRevisionParams) error {
	if err := f.fail("InsertDocRevision"); err != nil {
		return err
	}
	f.revisions = append(f.revisions, arg)
	return nil
}

func (f *fakeStore) ListAllIssueViewsForUser(_ context.Context, _ db.ListAllIssueViewsForUserParams) ([]db.IssueView, error) {
	if err := f.fail("ListAllIssueViewsForUser"); err != nil {
		return nil, err
	}
	return append([]db.IssueView{}, f.views...), nil
}

func (f *fakeStore) CreateIssueView(_ context.Context, arg db.CreateIssueViewParams) (db.IssueView, error) {
	if err := f.fail("CreateIssueView"); err != nil {
		return db.IssueView{}, err
	}
	v := db.IssueView{
		ID:                newUUID(),
		WorkspaceID:       arg.WorkspaceID,
		OwnerID:           arg.OwnerID,
		Name:              arg.Name,
		ScopeType:         arg.ScopeType,
		ScopeID:           arg.ScopeID,
		ScopeVariant:      arg.ScopeVariant,
		Visibility:        arg.Visibility,
		DefinitionVersion: arg.DefinitionVersion,
		Query:             arg.Query,
		Display:           arg.Display,
		Revision:          1,
	}
	f.views = append(f.views, v)
	return v, nil
}

func labelByName(t *testing.T, f *fakeStore, name string) db.IssueLabel {
	t.Helper()
	for _, l := range f.labels {
		if l.Name == name {
			return l
		}
	}
	t.Fatalf("label %q was not seeded", name)
	return db.IssueLabel{}
}

func folderByTitle(t *testing.T, f *fakeStore, title string) db.DocFolder {
	t.Helper()
	for _, folder := range f.folders {
		if folder.Title == title {
			return folder
		}
	}
	t.Fatalf("folder %q was not seeded", title)
	return db.DocFolder{}
}

func propertyByName(t *testing.T, f *fakeStore, name string) db.IssueProperty {
	t.Helper()
	for _, p := range f.properties {
		if p.Name == name {
			return p
		}
	}
	t.Fatalf("property %q was not seeded", name)
	return db.IssueProperty{}
}

func TestEnsureSeedsEveryDefaultOnAnEmptyWorkspace(t *testing.T) {
	f := &fakeStore{}
	wsID, ownerID := newUUID(), newUUID()

	if err := Ensure(context.Background(), f, wsID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}

	if f.locks != 1 {
		t.Fatalf("doc tree lock taken %d times, want 1", f.locks)
	}

	wantProperties := map[string]string{
		"类型": "select", "来源": "select", "目标版本": "text",
		RequirementLevelPropertyName: "select",
		RequirementTypePropertyName:  "select", StartPhasePropertyName: "select",
		RequirementStatePropertyName: "select", ConfirmerPropertyName: "select",
	}
	if len(f.properties) != len(wantProperties) {
		t.Fatalf("seeded %d properties, want %d", len(f.properties), len(wantProperties))
	}
	for name, wantType := range wantProperties {
		p := propertyByName(t, f, name)
		if p.Type != wantType {
			t.Errorf("property %q type = %q, want %q", name, p.Type, wantType)
		}
		if p.WorkspaceID != wsID {
			t.Errorf("property %q workspace = %v, want %v", name, p.WorkspaceID, wsID)
		}
	}

	var typeConfig struct {
		Options []struct {
			ID    string `json:"id"`
			Name  string `json:"name"`
			Color string `json:"color"`
		} `json:"options"`
	}
	raw := propertyByName(t, f, "类型").Config
	if err := json.Unmarshal(raw, &typeConfig); err != nil {
		t.Fatalf("decode 类型 config %s: %v", raw, err)
	}
	if len(typeConfig.Options) != 2 {
		t.Fatalf("类型 has %d options, want 2: %s", len(typeConfig.Options), raw)
	}
	if typeConfig.Options[0].ID != OptionTypeRequirement || typeConfig.Options[0].Name != "需求" {
		t.Errorf("类型 first option = %+v, want the requirement option", typeConfig.Options[0])
	}
	if typeConfig.Options[1].ID != OptionTypeTask || typeConfig.Options[1].Name != "任务" {
		t.Errorf("类型 second option = %+v, want the task option", typeConfig.Options[1])
	}

	wantLabels := []string{"需求", "来源:客户", "来源:内部", "来源:用户反馈", "来源:工单", "来源:其他"}
	if len(f.labels) != len(wantLabels) {
		t.Fatalf("seeded %d labels, want %d", len(f.labels), len(wantLabels))
	}
	for _, name := range wantLabels {
		l := labelByName(t, f, name)
		if l.ResourceType != "issue" {
			t.Errorf("label %q resource type = %q, want issue", name, l.ResourceType)
		}
	}

	root := folderByTitle(t, f, PoolFolderTitle)
	if root.ParentID.Valid {
		t.Errorf("folder %q has parent %v, want a root folder", PoolFolderTitle, root.ParentID)
	}
	for _, title := range []string{PRDFolderTitle, ResearchFolderTitle} {
		child := folderByTitle(t, f, title)
		if child.ParentID != root.ID {
			t.Errorf("folder %q parent = %v, want the pool folder %v", title, child.ParentID, root.ID)
		}
	}

	if len(f.docs) != 2 {
		t.Fatalf("seeded %d docs, want 2", len(f.docs))
	}
	wantDocFolders := map[string]string{PRDTemplateTitle: PRDFolderTitle, ResearchTemplateTitle: ResearchFolderTitle}
	for title, folderTitle := range wantDocFolders {
		var doc db.Doc
		for _, d := range f.docs {
			if d.Title == title {
				doc = d
			}
		}
		if doc.ID == (pgtype.UUID{}) {
			t.Fatalf("doc %q was not seeded", title)
		}
		if doc.FolderID != folderByTitle(t, f, folderTitle).ID {
			t.Errorf("doc %q folder = %v, want the %q folder", title, doc.FolderID, folderTitle)
		}
		if doc.Content == "" {
			t.Errorf("doc %q has no template content", title)
		}
		if doc.CreatedByType != actorTypeMember || doc.CreatedByID != ownerID {
			t.Errorf("doc %q author = %s/%v, want the workspace owner", title, doc.CreatedByType, doc.CreatedByID)
		}
	}

	if len(f.versions) != len(f.docs) {
		t.Fatalf("seeded %d doc versions, want one per doc (%d)", len(f.versions), len(f.docs))
	}
	for _, v := range f.versions {
		if v.Number != 1 || v.Action != "create" {
			t.Errorf("doc version %q = number %d action %q, want 1/create", v.Title, v.Number, v.Action)
		}
	}
	if len(f.revisions) != len(f.docs) {
		t.Fatalf("seeded %d doc revisions, want one per doc (%d)", len(f.revisions), len(f.docs))
	}
	for _, r := range f.revisions {
		if r.Revision != 1 || r.Content == "" {
			t.Errorf("doc revision = %+v, want revision 1 with content", r)
		}
	}

	if len(f.views) != 1 {
		t.Fatalf("seeded %d saved views, want 1", len(f.views))
	}
	view := f.views[0]
	if view.Name != PoolViewName {
		t.Errorf("view name = %q, want %q", view.Name, PoolViewName)
	}
	if view.ScopeType != "workspace" || view.Visibility != "workspace" {
		t.Errorf("view scope/visibility = %q/%q, want workspace/workspace", view.ScopeType, view.Visibility)
	}
	if view.OwnerID != ownerID {
		t.Errorf("view owner = %v, want the workspace owner %v", view.OwnerID, ownerID)
	}
	if view.DefinitionVersion != issueViewDefinitionVersion {
		t.Errorf("view definition version = %d, want %d", view.DefinitionVersion, issueViewDefinitionVersion)
	}

	var query struct {
		LabelFilters  []string `json:"labelFilters"`
		StatusFilters []string `json:"statusFilters"`
	}
	if err := json.Unmarshal(view.Query, &query); err != nil {
		t.Fatalf("decode view query %s: %v", view.Query, err)
	}
	wantLabelID := uuidText(labelByName(t, f, RequirementLabelName).ID)
	if len(query.LabelFilters) != 1 || query.LabelFilters[0] != wantLabelID {
		t.Errorf("view label filters = %v, want [%s]", query.LabelFilters, wantLabelID)
	}
	if len(query.StatusFilters) != 1 || query.StatusFilters[0] != PoolStatusKey {
		t.Errorf("view status filters = %v, want [%s]", query.StatusFilters, PoolStatusKey)
	}

	var display struct {
		SortBy        string `json:"sortBy"`
		SortDirection string `json:"sortDirection"`
		ViewMode      string `json:"viewMode"`
	}
	if err := json.Unmarshal(view.Display, &display); err != nil {
		t.Fatalf("decode view display %s: %v", view.Display, err)
	}
	if display.SortBy != "priority" || display.SortDirection != "asc" {
		t.Errorf("view sort = %s/%s, want priority/asc", display.SortBy, display.SortDirection)
	}
	if display.ViewMode != "table" {
		t.Errorf("view mode = %q, want table", display.ViewMode)
	}
}

func TestEnsureSeedsRequirementStateAndConfirmerProperties(t *testing.T) {
	f := &fakeStore{}
	wsID, ownerID := newUUID(), newUUID()

	if err := Ensure(context.Background(), f, wsID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}

	type option struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	decode := func(name string) []option {
		var config struct {
			Options []option `json:"options"`
		}
		raw := propertyByName(t, f, name).Config
		if err := json.Unmarshal(raw, &config); err != nil {
			t.Fatalf("decode %s config %s: %v", name, raw, err)
		}
		return config.Options
	}

	wantStates := []option{
		{OptionStateCandidate, "候选"},
		{OptionStatePending, "待确认"},
		{OptionStateConfirmed, "已确认"},
		{OptionStateScheduled, "已排期"},
		{OptionStateImplemented, "已实现"},
		{OptionStateRejected, "已拒绝"},
	}
	gotStates := decode(RequirementStatePropertyName)
	if len(gotStates) != len(wantStates) {
		t.Fatalf("%s has %d options, want %d: %+v", RequirementStatePropertyName, len(gotStates), len(wantStates), gotStates)
	}
	for i, want := range wantStates {
		if gotStates[i] != want {
			t.Errorf("%s option %d = %+v, want %+v", RequirementStatePropertyName, i, gotStates[i], want)
		}
	}

	wantConfirmers := []option{
		{OptionConfirmerCustomer, "客户"},
		{OptionConfirmerInternal, "内部"},
	}
	gotConfirmers := decode(ConfirmerPropertyName)
	if len(gotConfirmers) != len(wantConfirmers) {
		t.Fatalf("%s has %d options, want %d: %+v", ConfirmerPropertyName, len(gotConfirmers), len(wantConfirmers), gotConfirmers)
	}
	for i, want := range wantConfirmers {
		if gotConfirmers[i] != want {
			t.Errorf("%s option %d = %+v, want %+v", ConfirmerPropertyName, i, gotConfirmers[i], want)
		}
	}
}

func TestEnsureIsIdempotent(t *testing.T) {
	f := &fakeStore{}
	wsID, ownerID := newUUID(), newUUID()
	ctx := context.Background()

	if err := Ensure(ctx, f, wsID, ownerID); err != nil {
		t.Fatalf("first Ensure: %v", err)
	}
	properties, labels, folders := len(f.properties), len(f.labels), len(f.folders)
	docs, versions, revisions, views := len(f.docs), len(f.versions), len(f.revisions), len(f.views)

	if err := Ensure(ctx, f, wsID, ownerID); err != nil {
		t.Fatalf("second Ensure: %v", err)
	}

	if len(f.properties) != properties || len(f.labels) != labels || len(f.folders) != folders {
		t.Errorf("second Ensure re-created catalog rows: properties %d/%d, labels %d/%d, folders %d/%d",
			len(f.properties), properties, len(f.labels), labels, len(f.folders), folders)
	}
	if len(f.docs) != docs || len(f.versions) != versions || len(f.revisions) != revisions {
		t.Errorf("second Ensure re-created doc rows: docs %d/%d, versions %d/%d, revisions %d/%d",
			len(f.docs), docs, len(f.versions), versions, len(f.revisions), revisions)
	}
	if len(f.views) != views {
		t.Errorf("second Ensure created %d views, want %d", len(f.views), views)
	}
}

func TestEnsureKeepsConfigurationTheWorkspaceAlreadyHas(t *testing.T) {
	f := &fakeStore{}
	wsID, ownerID := newUUID(), newUUID()

	existingProperty := db.IssueProperty{
		ID: newUUID(), WorkspaceID: wsID, Name: "类型", Type: "text", Config: []byte(`{}`),
	}
	existingLabel := db.IssueLabel{
		ID: newUUID(), WorkspaceID: wsID, ResourceType: "issue", Name: RequirementLabelName, Color: "#000000",
	}
	existingFolder := db.DocFolder{ID: newUUID(), WorkspaceID: wsID, Title: PoolFolderTitle}
	existingView := db.IssueView{
		ID: newUUID(), WorkspaceID: wsID, OwnerID: newUUID(), Name: PoolViewName,
		ScopeType: "workspace", Visibility: "workspace", DefinitionVersion: 1,
		Query: []byte(`{"statusFilters":["todo"]}`),
	}
	f.properties = append(f.properties, existingProperty)
	f.labels = append(f.labels, existingLabel)
	f.folders = append(f.folders, existingFolder)
	f.views = append(f.views, existingView)

	if err := Ensure(context.Background(), f, wsID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}

	if got := propertyByName(t, f, "类型"); got.ID != existingProperty.ID || got.Type != "text" {
		t.Errorf("existing property was replaced: %+v", got)
	}
	if got := labelByName(t, f, RequirementLabelName); got.ID != existingLabel.ID || got.Color != "#000000" {
		t.Errorf("existing label was replaced: %+v", got)
	}
	if got := folderByTitle(t, f, PoolFolderTitle); got.ID != existingFolder.ID {
		t.Errorf("existing folder was replaced: %+v", got)
	}
	if len(f.folders) != 3 {
		t.Errorf("seeded %d folders, want the existing pool folder plus PRD and 调研", len(f.folders))
	}
	for _, title := range []string{PRDFolderTitle, ResearchFolderTitle} {
		if got := folderByTitle(t, f, title); got.ParentID != existingFolder.ID {
			t.Errorf("folder %q parent = %v, want the existing pool folder", title, got.ParentID)
		}
	}
	if len(f.views) != 1 || f.views[0].ID != existingView.ID {
		t.Errorf("existing view was replaced: %+v", f.views)
	}
	// The requirement label still has to exist so the pool view's filter can
	// name it; seeding only fills the gaps.
	if len(f.labels) != len(labelSeeds) {
		t.Errorf("seeded %d labels, want %d", len(f.labels), len(labelSeeds))
	}
}

func TestEnsureKeepsADocThatAlreadySitsInTheTemplateFolder(t *testing.T) {
	f := &fakeStore{}
	wsID, ownerID := newUUID(), newUUID()
	root := db.DocFolder{ID: newUUID(), WorkspaceID: wsID, Title: PoolFolderTitle}
	prd := db.DocFolder{ID: newUUID(), WorkspaceID: wsID, ParentID: root.ID, Title: PRDFolderTitle}
	f.folders = append(f.folders, root, prd)
	f.docs = append(f.docs, db.Doc{
		ID: newUUID(), WorkspaceID: wsID, FolderID: prd.ID, Title: PRDTemplateTitle,
		Content: "member edited", Revision: 1, VersionCount: 1,
	})

	if err := Ensure(context.Background(), f, wsID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}

	if len(f.docs) != 2 {
		t.Fatalf("seeded %d docs, want the existing PRD template plus the research template", len(f.docs))
	}
	for _, d := range f.docs {
		if d.Title == PRDTemplateTitle && d.Content != "member edited" {
			t.Errorf("existing PRD template content was overwritten: %q", d.Content)
		}
	}
}

func TestEnsureReportsTheFailingStep(t *testing.T) {
	steps := []string{
		"LockDocTree",
		"ListIssueProperties",
		"CreateIssueProperty",
		"ListLabels",
		"CreateLabel",
		"ListDocFolders",
		"CreateDocFolder",
		"ListDocs",
		"CreateDoc",
		"InsertDocVersion",
		"InsertDocRevision",
		"ListAllIssueViewsForUser",
		"CreateIssueView",
	}
	for _, step := range steps {
		t.Run(step, func(t *testing.T) {
			f := &fakeStore{failOn: step}
			err := Ensure(context.Background(), f, newUUID(), newUUID())
			if !errors.Is(err, errBoom) {
				t.Fatalf("Ensure error = %v, want the store failure", err)
			}
		})
	}
}

func TestEnsureWritesNothingWhenTheDocTreeLockFails(t *testing.T) {
	f := &fakeStore{failOn: "LockDocTree"}

	if err := Ensure(context.Background(), f, newUUID(), newUUID()); !errors.Is(err, errBoom) {
		t.Fatalf("Ensure error = %v, want the lock failure", err)
	}
	if len(f.properties) != 0 || len(f.labels) != 0 || len(f.folders) != 0 || len(f.docs) != 0 || len(f.views) != 0 {
		t.Errorf("Ensure wrote rows despite a failed lock: %d properties, %d labels, %d folders, %d docs, %d views",
			len(f.properties), len(f.labels), len(f.folders), len(f.docs), len(f.views))
	}
}
