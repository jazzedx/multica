package kbsync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

type fakeStore struct {
	links        map[string]Link
	docs         map[string]Doc
	folders      map[string]Folder
	linksUpserts int
	deletedDocs  []string
	deletedDirs  []string
	nextID       int
}

func newFakeStore() *fakeStore {
	return &fakeStore{links: map[string]Link{}, docs: map[string]Doc{}, folders: map[string]Folder{}}
}

func (s *fakeStore) id(prefix string) string {
	s.nextID++
	return fmt.Sprintf("%s-%d", prefix, s.nextID)
}

func (s *fakeStore) Links(context.Context, string) (map[string]Link, error) {
	out := make(map[string]Link, len(s.links))
	for key, link := range s.links {
		out[key] = link
	}
	return out, nil
}

func (s *fakeStore) CreateFolder(_ context.Context, folder Folder) (string, error) {
	folder.ID = s.id("folder")
	s.folders[folder.ID] = folder
	return folder.ID, nil
}

func (s *fakeStore) UpdateFolder(_ context.Context, folder Folder) error {
	s.folders[folder.ID] = folder
	return nil
}

func (s *fakeStore) CreateDoc(_ context.Context, doc Doc) (string, error) {
	doc.ID = s.id("doc")
	s.docs[doc.ID] = doc
	return doc.ID, nil
}

func (s *fakeStore) UpdateDoc(_ context.Context, doc Doc) error {
	s.docs[doc.ID] = doc
	return nil
}

func (s *fakeStore) UpsertLink(_ context.Context, _ string, link Link) error {
	s.links[linkKey(link.Kind, link.ExternalID)] = link
	s.linksUpserts++
	return nil
}

func (s *fakeStore) DeleteLink(_ context.Context, _, externalID, kind string) error {
	delete(s.links, linkKey(kind, externalID))
	return nil
}

func (s *fakeStore) DeleteDoc(_ context.Context, docID string) error {
	delete(s.docs, docID)
	s.deletedDocs = append(s.deletedDocs, docID)
	return nil
}

func (s *fakeStore) DeleteFolder(_ context.Context, folderID string) (bool, error) {
	for _, doc := range s.docs {
		if doc.FolderID != nil && *doc.FolderID == folderID {
			return false, nil
		}
	}
	for _, folder := range s.folders {
		if folder.ParentID != nil && *folder.ParentID == folderID {
			return false, nil
		}
	}
	delete(s.folders, folderID)
	s.deletedDirs = append(s.deletedDirs, folderID)
	return true, nil
}

type fakeRemote struct {
	nodes  []Node
	pages  map[string]Page
	assets map[string]AssetData
	fail   map[string]error
}

func (r *fakeRemote) Tree(context.Context) ([]Node, error) { return r.nodes, nil }

func (r *fakeRemote) Page(_ context.Context, id string) (Page, error) {
	if err := r.fail[id]; err != nil {
		return Page{}, err
	}
	page, ok := r.pages[id]
	if !ok {
		return Page{}, fmt.Errorf("missing page %s", id)
	}
	return page, nil
}

func (r *fakeRemote) Asset(_ context.Context, key string) (AssetData, error) {
	asset, ok := r.assets[key]
	if !ok {
		return AssetData{}, fmt.Errorf("missing asset %s", key)
	}
	return asset, nil
}

type fakeSink struct{ urls map[string]string }

func (s fakeSink) SaveAsset(_ context.Context, data AssetData) (string, error) {
	if url, ok := s.urls[data.Filename]; ok {
		return url, nil
	}
	return "", fmt.Errorf("no sink url for %s", data.Filename)
}

func TestRunMirrorsTreeThroughFolders(t *testing.T) {
	store := newFakeStore()
	remote := &fakeRemote{
		nodes: []Node{
			{ID: "A", Title: "Alpha"},
			{ID: "B", ParentID: "A", Title: "Beta"},
			{ID: "C", ParentID: "A", Title: "Gamma"},
			{ID: "D", ParentID: "B", Title: "Delta"},
		},
		pages: map[string]Page{
			"A": {ID: "A", Title: "Alpha", Markdown: "alpha body"},
			"B": {ID: "B", Title: "Beta", Markdown: "beta body"},
			"C": {ID: "C", Title: "Gamma", Markdown: "gamma body"},
			"D": {ID: "D", Title: "Delta", Markdown: "delta body"},
		},
	}
	engine := &Engine{Store: store}
	result, err := engine.Run(context.Background(), Source{ID: "src", Provider: ProviderConfluence}, remote)
	if err != nil {
		t.Fatal(err)
	}
	if result.DocsCreated != 4 || result.FoldersCreated != 2 {
		t.Fatalf("unexpected counts: %+v", result)
	}
	byExternal := map[string]Doc{}
	for _, doc := range store.docs {
		byExternal[doc.ExternalID] = doc
	}
	if byExternal["A"].FolderID != nil {
		t.Fatalf("top-level page should sit at the root, got %v", *byExternal["A"].FolderID)
	}
	alphaFolder := store.links[linkKey(KindFolder, "A")].LocalID
	betaFolder := store.links[linkKey(KindFolder, "B")].LocalID
	if alphaFolder == "" || betaFolder == "" {
		t.Fatalf("missing page folders: %+v", store.links)
	}
	if got := byExternal["B"].FolderID; got == nil || *got != alphaFolder {
		t.Fatalf("Beta folder = %v, want %s", got, alphaFolder)
	}
	if got := byExternal["D"].FolderID; got == nil || *got != betaFolder {
		t.Fatalf("Delta folder = %v, want %s", got, betaFolder)
	}
	if got := store.folders[betaFolder].Title; got != "Beta" {
		t.Fatalf("folder title = %q", got)
	}
}

func TestRunIsIncremental(t *testing.T) {
	store := newFakeStore()
	remote := &fakeRemote{
		nodes: []Node{{ID: "A", Title: "Alpha"}},
		pages: map[string]Page{"A": {ID: "A", Title: "Alpha", Markdown: "body"}},
	}
	engine := &Engine{Store: store}
	if _, err := engine.Run(context.Background(), Source{ID: "src"}, remote); err != nil {
		t.Fatal(err)
	}
	upserts := store.linksUpserts
	result, err := engine.Run(context.Background(), Source{ID: "src"}, remote)
	if err != nil {
		t.Fatal(err)
	}
	if result.DocsCreated != 0 || result.DocsUpdated != 0 {
		t.Fatalf("second run should be a no-op: %+v", result)
	}
	if store.linksUpserts != upserts {
		t.Fatalf("second run should not rewrite links")
	}
}

func TestRunUpdatesChangedContentAndParent(t *testing.T) {
	store := newFakeStore()
	remote := &fakeRemote{
		nodes: []Node{{ID: "A", Title: "Alpha"}, {ID: "B", Title: "Beta"}},
		pages: map[string]Page{
			"A": {ID: "A", Title: "Alpha", Markdown: "one"},
			"B": {ID: "B", Title: "Beta", Markdown: "two"},
		},
	}
	engine := &Engine{Store: store}
	if _, err := engine.Run(context.Background(), Source{ID: "src"}, remote); err != nil {
		t.Fatal(err)
	}
	remote.pages["B"] = Page{ID: "B", Title: "Beta renamed", Markdown: "two"}
	remote.nodes = []Node{{ID: "A", Title: "Alpha"}, {ID: "B", ParentID: "A", Title: "Beta renamed"}}
	result, err := engine.Run(context.Background(), Source{ID: "src"}, remote)
	if err != nil {
		t.Fatal(err)
	}
	if result.DocsUpdated != 1 || result.FoldersCreated != 1 {
		t.Fatalf("unexpected counts: %+v", result)
	}
	beta := store.links[linkKey(KindDoc, "B")]
	doc := store.docs[beta.LocalID]
	if doc.Title != "Beta renamed" || doc.Content != "two" {
		t.Fatalf("doc not updated: %+v", doc)
	}
	alphaFolder := store.links[linkKey(KindFolder, "A")].LocalID
	if doc.FolderID == nil || *doc.FolderID != alphaFolder {
		t.Fatalf("moved page kept folder %v", doc.FolderID)
	}
}

func TestRunDeletesMissingPagesAndEmptyFolders(t *testing.T) {
	store := newFakeStore()
	remote := &fakeRemote{
		nodes: []Node{{ID: "A", Title: "Alpha"}, {ID: "B", ParentID: "A", Title: "Beta"}},
		pages: map[string]Page{
			"A": {ID: "A", Title: "Alpha", Markdown: "a"},
			"B": {ID: "B", Title: "Beta", Markdown: "b"},
		},
	}
	engine := &Engine{Store: store}
	if _, err := engine.Run(context.Background(), Source{ID: "src"}, remote); err != nil {
		t.Fatal(err)
	}
	remote = &fakeRemote{nodes: []Node{{ID: "A", Title: "Alpha"}}, pages: map[string]Page{"A": {ID: "A", Title: "Alpha", Markdown: "a"}}}
	result, err := engine.Run(context.Background(), Source{ID: "src"}, remote)
	if err != nil {
		t.Fatal(err)
	}
	if result.DocsDeleted != 1 {
		t.Fatalf("expected Beta to be deleted: %+v", result)
	}
	if _, ok := store.links[linkKey(KindDoc, "B")]; ok {
		t.Fatal("deleted page link remains")
	}
}

func TestRunInlinesAssetsAndFallsBackToAltText(t *testing.T) {
	store := newFakeStore()
	remote := &fakeRemote{
		nodes: []Node{{ID: "A", Title: "Alpha"}},
		pages: map[string]Page{"A": {ID: "A", Title: "Alpha",
			Markdown: "![good](kbsync-asset:attachment:1) and ![bad](kbsync-asset:attachment:2)"}},
		assets: map[string]AssetData{
			"attachment:1": {Filename: "good.png", ContentType: "image/png", Bytes: []byte("png")},
		},
	}
	sink := fakeSink{urls: map[string]string{"good.png": "https://files.example/good.png"}}
	engine := &Engine{Store: store, Sink: sink}
	result, err := engine.Run(context.Background(), Source{ID: "src"}, remote)
	if err != nil {
		t.Fatal(err)
	}
	if result.AssetsSkipped != 1 {
		t.Fatalf("expected one skipped asset: %+v", result)
	}
	link := store.links[linkKey(KindDoc, "A")]
	content := store.docs[link.LocalID].Content
	if !strings.Contains(content, "https://files.example/good.png") {
		t.Fatalf("asset URL missing: %q", content)
	}
	if strings.Contains(content, "kbsync-asset:") {
		t.Fatalf("placeholder survived: %q", content)
	}
	if !strings.Contains(content, "*[bad]*") {
		t.Fatalf("missing asset should keep alt text: %q", content)
	}
}

func TestRunReportsPageFailureWithoutStopping(t *testing.T) {
	store := newFakeStore()
	remote := &fakeRemote{
		nodes: []Node{{ID: "A", Title: "Alpha"}, {ID: "B", Title: "Beta"}},
		pages: map[string]Page{"A": {ID: "A", Title: "Alpha", Markdown: "a"}},
		fail:  map[string]error{"B": fmt.Errorf("denied")},
	}
	engine := &Engine{Store: store}
	result, err := engine.Run(context.Background(), Source{ID: "src"}, remote)
	if err != nil {
		t.Fatal(err)
	}
	if result.DocsCreated != 1 || !result.Failed() {
		t.Fatalf("expected partial result: %+v", result)
	}
}

func TestStorageToMarkdownCoversCommonConfluenceMarkup(t *testing.T) {
	storage := `<h2>标题</h2>
<p>Hello <strong>bold</strong> and <em>italic</em> with <a href="https://example.test/x">a link</a>.</p>
<ul><li>one</li><li>two</li></ul>
<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">go</ac:parameter><ac:plain-text-body>fmt.Println(1)</ac:plain-text-body></ac:structured-macro>
<ac:image ac:alt="架构图"><ri:attachment ri:filename="arch.png"/></ac:image>
<ac:link><ri:attachment ri:filename="spec.pdf"/><ac:link-body>规格书</ac:link-body></ac:link>
<table><tbody><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></tbody></table>`
	doc := StorageToMarkdown(storage, []StoredAttachment{
		{ID: "900", Filename: "arch.png", ContentType: "image/png"},
		{ID: "901", Filename: "spec.pdf", ContentType: "application/pdf"},
	})
	for _, want := range []string{
		"## 标题",
		"**bold**",
		"*italic*",
		"[a link](https://example.test/x)",
		"- one",
		"- two",
		"```go\nfmt.Println(1)\n```",
		"![架构图](kbsync-asset:attachment:900)",
		"[规格书](kbsync-asset:attachment:901)",
		"| A | B |",
		"| 1 | 2 |",
	} {
		if !strings.Contains(doc, want) {
			t.Fatalf("missing %q in:\n%s", want, doc)
		}
	}
}

func TestStorageToMarkdownDropsUnsafeLinks(t *testing.T) {
	doc := StorageToMarkdown(`<p><a href="javascript:alert(1)">click</a></p>`, nil)
	if strings.Contains(doc, "javascript:") {
		t.Fatalf("unsafe link survived: %q", doc)
	}
	if !strings.Contains(doc, "click") {
		t.Fatalf("link text lost: %q", doc)
	}
}

func TestOnesBlocksToMarkdown(t *testing.T) {
	content := json.RawMessage(`{"blocks":[
{"id":"b1","type":"heading","level":2,"text":[{"insert":"Overview"}]},
{"id":"b2","type":"text","text":[{"insert":"Plain paragraph"}]},
{"id":"b3","type":"bulleted_list_item","text":[{"insert":"item"}]},
{"id":"b4","type":"code","language":"python","text":[{"insert":"print(1)"}]},
{"id":"b5","type":"image","url":"https://files.example/a.png","alt":"图"},
{"id":"b6","type":"unknown_future_block","text":[{"insert":"kept"}]}]}`)
	doc := OnesBlocksToMarkdown(content)
	for _, want := range []string{"## Overview", "Plain paragraph", "- item", "```python", "![图](https://files.example/a.png)", "kept"} {
		if !strings.Contains(doc, want) {
			t.Fatalf("missing %q in:\n%s", want, doc)
		}
	}
}

func TestOnesBlocksToMarkdownAcceptsEveryTextShape(t *testing.T) {
	// ONES has returned block text as a run list, a plain string and a list of
	// strings across versions; each must reach the doc body.
	content := json.RawMessage(`{"blocks":[
{"id":"b1","type":"paragraph","text":"string paragraph"},
{"id":"b2","type":"paragraph","text":["list"," of ","strings"]},
{"id":"b3","type":"paragraph","contents":"contents field"},
{"id":"b4","type":"paragraph","content":{"text":"object content"}},
{"id":"b5","type":"table","rows":[["h1","h2"],["a",{"insert":"b"}]]}]}`)
	doc := OnesBlocksToMarkdown(content)
	for _, want := range []string{"string paragraph", "list of strings", "contents field", "object content", "| h1 | h2 |", "| a | b |"} {
		if !strings.Contains(doc, want) {
			t.Fatalf("missing %q in:\n%s", want, doc)
		}
	}
}

func TestOnesBlocksToMarkdownNeverDropsUnrecognisedContent(t *testing.T) {
	// A shape the converter has no case for still yields the page's text: an
	// empty doc is the reported failure this fallback exists to prevent.
	content := json.RawMessage(`{"blocks":[{"id":"b1","type":"future_block","data":{"text":"body kept"}}]}`)
	if doc := OnesBlocksToMarkdown(content); !strings.Contains(doc, "body kept") {
		t.Fatalf("unrecognised block dropped its text: %q", doc)
	}
	// A bare JSON string body is text as well.
	if doc := OnesBlocksToMarkdown(json.RawMessage(`"plain body"`)); !strings.Contains(doc, "plain body") {
		t.Fatalf("string body lost: %q", doc)
	}
	// Identifiers alone are not content, so a body of nothing but ids stays
	// empty rather than turning into noise.
	if doc := OnesBlocksToMarkdown(json.RawMessage(`{"blocks":[{"id":"0f8a1b2c3d4e5f6071829304a5b6c7d8","type":"text"}]}`)); strings.TrimSpace(doc) != "" {
		t.Fatalf("identifiers leaked into the body: %q", doc)
	}
}

func TestOrderByDepthPutsParentsFirstAndSurvivesCycles(t *testing.T) {
	nodes := []Node{
		{ID: "child", ParentID: "parent"},
		{ID: "parent"},
		{ID: "loop1", ParentID: "loop2"},
		{ID: "loop2", ParentID: "loop1"},
	}
	ordered := orderByDepth(nodes)
	if ordered[0].ID != "parent" {
		t.Fatalf("parent should come first: %+v", ordered)
	}
	if len(ordered) != len(nodes) {
		t.Fatalf("cycle dropped nodes: %+v", ordered)
	}
}

func TestParseRemoteTime(t *testing.T) {
	if got := parseRemoteTime("2026-02-03T04:05:06.000+08:00"); got.IsZero() {
		t.Fatal("RFC3339 with offset did not parse")
	}
	if got := parseRemoteTime("not a time"); !got.IsZero() {
		t.Fatalf("garbage parsed as %v", got)
	}
	_ = time.RFC3339
}

func TestSelectNodesKeepsSelectionAndItsAncestors(t *testing.T) {
	nodes := []Node{
		{ID: "A", Title: "Alpha"},
		{ID: "B", ParentID: "A", Title: "Beta"},
		{ID: "C", ParentID: "A", Title: "Gamma"},
		{ID: "D", ParentID: "B", Title: "Delta"},
	}
	if got := selectNodes(nodes, nil); len(got) != len(nodes) {
		t.Fatalf("empty selection should keep the whole tree: %+v", got)
	}
	got := selectNodes(nodes, []string{" D ", "D", ""})
	if len(got) != 3 {
		t.Fatalf("selection should keep D and its ancestors: %+v", got)
	}
	byID := map[string]Node{}
	for _, node := range got {
		byID[node.ID] = node
	}
	for _, id := range []string{"A", "B"} {
		if !byID[id].Container {
			t.Fatalf("%s is only an ancestor and must be a container: %+v", id, byID[id])
		}
	}
	if byID["D"].Container {
		t.Fatalf("the selected page must stay a doc: %+v", byID["D"])
	}
	if _, ok := byID["C"]; ok {
		t.Fatalf("unselected sibling survived: %+v", got)
	}
}

func TestRunMirrorsOnlyTheSelectedPages(t *testing.T) {
	store := newFakeStore()
	remote := &fakeRemote{
		nodes: []Node{
			{ID: "A", Title: "Alpha"},
			{ID: "B", ParentID: "A", Title: "Beta"},
			{ID: "C", ParentID: "A", Title: "Gamma"},
			{ID: "D", ParentID: "B", Title: "Delta"},
		},
		pages: map[string]Page{
			"A": {ID: "A", Title: "Alpha", Markdown: "alpha body"},
			"B": {ID: "B", Title: "Beta", Markdown: "beta body"},
			"C": {ID: "C", Title: "Gamma", Markdown: "gamma body"},
			"D": {ID: "D", Title: "Delta", Markdown: "delta body"},
		},
	}
	engine := &Engine{Store: store}
	result, err := engine.Run(context.Background(), Source{ID: "src", Selection: []string{"D", "C"}}, remote)
	if err != nil {
		t.Fatal(err)
	}
	if result.DocsCreated != 2 || result.FoldersCreated != 2 {
		t.Fatalf("unexpected counts: %+v", result)
	}
	byExternal := map[string]Doc{}
	for _, doc := range store.docs {
		byExternal[doc.ExternalID] = doc
	}
	if _, ok := byExternal["A"]; ok {
		t.Fatal("an unselected ancestor must not become a doc")
	}
	if _, ok := byExternal["B"]; ok {
		t.Fatal("an unselected ancestor must not become a doc")
	}
	if _, ok := byExternal["C"]; !ok {
		t.Fatal("selected page C is missing")
	}
	if _, ok := byExternal["D"]; !ok {
		t.Fatal("selected page D is missing")
	}
	alphaFolder := store.links[linkKey(KindFolder, "A")].LocalID
	betaFolder := store.links[linkKey(KindFolder, "B")].LocalID
	if alphaFolder == "" || betaFolder == "" {
		t.Fatalf("ancestor folders were not created: %+v", store.links)
	}
	if got := byExternal["D"].FolderID; got == nil || *got != betaFolder {
		t.Fatalf("Delta folder = %v, want %s", got, betaFolder)
	}
	if got := byExternal["C"].FolderID; got == nil || *got != alphaFolder {
		t.Fatalf("Gamma folder = %v, want %s", got, alphaFolder)
	}
}

type fakeClient struct {
	replies map[string]string
	fail    map[string]error
	calls   []string
}

func (c *fakeClient) Read(_ context.Context, provider Provider, action string, _ map[string]any) (json.RawMessage, error) {
	key := string(provider) + "/" + action
	c.calls = append(c.calls, key)
	if err := c.fail[key]; err != nil {
		return nil, err
	}
	reply, ok := c.replies[key]
	if !ok {
		return nil, fmt.Errorf("unexpected read %s", key)
	}
	return json.RawMessage(reply), nil
}

func TestListSpacesReadsBothProviders(t *testing.T) {
	client := &fakeClient{replies: map[string]string{
		"confluence/spaces": `{"account":"demo","spaces":[{"id":"RD","name":"R&D"},{"id":"NONAME","name":""},{"id":"","name":"skip"}]}`,
		"ones/spaces":       `{"spaces":[{"id":"s1","name":"示例知识库","root_id":"p1"},{"id":"","name":"skip"}]}`,
	}}
	account, spaces, err := ListSpaces(context.Background(), client, ProviderConfluence, "")
	if err != nil {
		t.Fatal(err)
	}
	if account != "demo" {
		t.Fatalf("account = %q, want demo", account)
	}
	if len(spaces) != 2 || spaces[0].ID != "RD" || spaces[0].Name != "R&D" || spaces[1].Name != "NONAME" {
		t.Fatalf("unexpected confluence spaces: %+v", spaces)
	}
	_, spaces, err = ListSpaces(context.Background(), client, ProviderOnes, "team-1")
	if err != nil {
		t.Fatal(err)
	}
	if len(spaces) != 1 || spaces[0].ID != "s1" || spaces[0].Name != "示例知识库" || spaces[0].RootID != "p1" {
		t.Fatalf("unexpected ones spaces: %+v", spaces)
	}
}

func TestProviderRemotesParseStationReplies(t *testing.T) {
	client := &fakeClient{replies: map[string]string{
		"confluence/tree": `{"nodes":[{"id":"10","parent_id":"1","title":"Guide","updated_at":"2024-05-01T10:00:00Z"}]}`,
		"confluence/page": `{"id":"10","title":"Guide","updated_at":"2024-05-01T10:00:00Z","format":"storage","body":"<p>Hello</p>","attachments":[{"id":"20","filename":"a.png","content_type":"image/png","size_bytes":3}]}`,
		"ones/tree":       `{"nodes":[{"id":"p2","parent_id":"p1","title":"子页面"},{"id":"p1","parent_id":"p1","title":"根"}]}`,
		"ones/page":       `{"id":"p2","title":"子页面","format":"blocks","body":"{\"blocks\":[{\"type\":\"text\",\"text\":[{\"insert\":\"你好\"}]}]}"}`,
	}}
	confluence, err := NewRemote(Source{Provider: ProviderConfluence, RemoteSpace: "RD"}, client)
	if err != nil {
		t.Fatal(err)
	}
	nodes, err := confluence.Tree(context.Background())
	if err != nil || len(nodes) != 1 || nodes[0].ID != "10" || nodes[0].ParentID != "1" || nodes[0].Title != "Guide" {
		t.Fatalf("confluence tree = %+v, %v", nodes, err)
	}
	if nodes[0].UpdatedAt.IsZero() {
		t.Fatal("confluence tree dropped the update time")
	}
	page, err := confluence.Page(context.Background(), "10")
	if err != nil {
		t.Fatal(err)
	}
	if page.Title != "Guide" || !strings.Contains(page.Markdown, "Hello") {
		t.Fatalf("confluence page = %+v", page)
	}
	ones, err := NewRemote(Source{Provider: ProviderOnes, RemoteSpace: "s1", Team: "team-1"}, client)
	if err != nil {
		t.Fatal(err)
	}
	nodes, err = ones.Tree(context.Background())
	if err != nil || len(nodes) != 2 {
		t.Fatalf("ones tree = %+v, %v", nodes, err)
	}
	if nodes[0].ParentID != "p1" || nodes[1].ParentID != "" {
		t.Fatalf("ones parents = %+v", nodes)
	}
	page, err = ones.Page(context.Background(), "p2")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(page.Markdown, "你好") {
		t.Fatalf("ones page markdown = %q", page.Markdown)
	}
}

func TestListSpacesReportsStationWithoutSync(t *testing.T) {
	client := &fakeClient{fail: map[string]error{
		"confluence/spaces": fmt.Errorf("%w: 中转站需要升级", ErrCapability),
	}}
	_, _, err := ListSpaces(context.Background(), client, ProviderConfluence, "")
	if !errors.Is(err, ErrCapability) {
		t.Fatalf("a station without sync should be reported as a capability error, got %v", err)
	}
	if _, _, err := ListSpaces(context.Background(), client, Provider("gitlab"), ""); !errors.Is(err, ErrUnsupportedProvider) {
		t.Fatalf("unexpected provider should be refused, got %v", err)
	}
}

func TestListTeamsReadsTheTokensTeams(t *testing.T) {
	client := &fakeClient{replies: map[string]string{
		"ones/teams": `{"teams":[{"id":"YM4DjGQY","name":"研发团队"},{"id":"team-2","name":""},{"id":"YM4DjGQY","name":"duplicate"},{"id":"","name":"skip"}]}`,
	}}
	teams, err := ListTeams(context.Background(), client, ProviderOnes)
	if err != nil {
		t.Fatal(err)
	}
	if len(teams) != 2 || teams[0].ID != "YM4DjGQY" || teams[0].Name != "研发团队" || teams[1].ID != "team-2" || teams[1].Name != "team-2" {
		t.Fatalf("teams = %+v", teams)
	}
	if _, err := ListTeams(context.Background(), client, Provider("gitlab")); !errors.Is(err, ErrUnsupportedProvider) {
		t.Fatalf("err = %v", err)
	}
}

func TestListTeamsSurfacesAStationFailure(t *testing.T) {
	client := &fakeClient{fail: map[string]error{"ones/teams": ErrCapability}}
	if _, err := ListTeams(context.Background(), client, ProviderOnes); !errors.Is(err, ErrCapability) {
		t.Fatalf("err = %v", err)
	}
}

// ONES Wiki syncs over an OpenAPI that takes a personal access token and no
// domain account, and the token names no team. A connection without either
// used to save fine and then fail every run with an opaque 502.
func TestConnectionProblem(t *testing.T) {
	cases := []struct {
		name     string
		provider Provider
		token    string
		team     string
		appID    string
		want     string
	}{
		{"complete", ProviderOnes, "tok", "YM4DjGQY", "", ""},
		{"no token", ProviderOnes, "", "YM4DjGQY", "", MissingToken},
		{"blank token", ProviderOnes, "   ", "YM4DjGQY", "", MissingToken},
		{"no team", ProviderOnes, "tok", "", "", MissingTeam},
		{"confluence has no token or team", ProviderConfluence, "", "", "", ""},
		{"feishu application has both parts", ProviderFeishu, "secret", "", "cli_abc", ""},
		{"feishu without a secret", ProviderFeishu, "", "", "cli_abc", MissingToken},
		{"feishu without an app id", ProviderFeishu, "secret", "", "", MissingAppID},
		{"dingtalk without an app key", ProviderDingtalk, "secret", "", "", MissingAppID},
		{"dingtalk application has both parts", ProviderDingtalk, "secret", "", "dingkey", ""},
	}
	for _, test := range cases {
		if got := ConnectionProblem(test.provider, test.token, test.team, test.appID); got != test.want {
			t.Fatalf("%s: got %q, want %q", test.name, got, test.want)
		}
	}
}
