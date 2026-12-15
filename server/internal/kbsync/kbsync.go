// Package kbsync mirrors an external knowledge base (ONES Wiki or Confluence)
// into a workspace's docs. The sync is one-way: the remote service is the only
// author, so a local edit is overwritten the next time the remote page changes
// and a page deleted remotely is deleted locally.
//
// Every remote page becomes one Multica doc. A page that has child pages also
// gets a folder with the same title, and its children are placed in that
// folder — the docs tree holds docs in folders, so this is what lets the
// remote hierarchy survive the copy.
package kbsync

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
)

// Provider names one supported remote knowledge base.
type Provider string

const (
	ProviderOnes       Provider = "ones"
	ProviderConfluence Provider = "confluence"
	// ProviderFeishu and ProviderDingtalk mirror the group documents of the
	// hosted collaboration platforms. They sign in an application (App ID /
	// App Secret) rather than a member's personal account.
	ProviderFeishu   Provider = "feishu"
	ProviderDingtalk Provider = "dingtalk"
)

// Supported reports whether the provider names a knowledge base this package
// can mirror.
func Supported(provider Provider) bool {
	switch provider {
	case ProviderOnes, ProviderConfluence, ProviderFeishu, ProviderDingtalk:
		return true
	default:
		return false
	}
}

// Missing names the part of a connection that is absent. An ONES Wiki sync
// reads its OpenAPI with a personal access token and no domain account, and
// such a token names no team, so every read needs both.
const (
	MissingToken    = "token"
	MissingTeam     = "team"
	MissingAppID    = "app_id"
	MissingEndpoint = "endpoint"
)

// ConnectionProblem reports what a connection is missing to sync at all, or
// "" when it is complete. The caller turns the name into a message a member
// can act on.
func ConnectionProblem(provider Provider, token, team, appID string) string {
	if strings.TrimSpace(token) == "" && (provider == ProviderOnes || provider == ProviderFeishu || provider == ProviderDingtalk) {
		return MissingToken
	}
	switch provider {
	case ProviderFeishu, ProviderDingtalk:
		// The hosted platforms sign in an application, whose id and secret are
		// both required; there is no member account to fall back on.
		if strings.TrimSpace(appID) == "" {
			return MissingAppID
		}
	case ProviderOnes:
		if strings.TrimSpace(team) == "" {
			return MissingTeam
		}
	}
	return ""
}

var (
	ErrUnsupportedProvider = errors.New("unsupported knowledge base provider")
	// ErrCapability means the relay station in front of the source does not
	// expose a tool this provider needs (for example ONES tree reads, which
	// need the optional ones-mcp-plus extension).
	ErrCapability = errors.New("relay station does not offer the tools this sync needs")
)

// Source is one configured sync source.
type Source struct {
	ID          string
	WorkspaceID string
	// Connection names how the source reaches the platform: "direct" reads it
	// from the server, "relay" through a station in the member's network.
	Connection string
	RelayID    string
	// BaseURL is the platform's endpoint when the source names its own.
	BaseURL      string
	MCPServerID  string
	Name         string
	Provider     Provider
	RemoteSpace  string
	RemoteRootID string
	// Selection holds the remote page ids a source mirrors. Empty means the
	// whole space; otherwise only the selected pages and the ancestors that
	// carry them are synced.
	Selection      []string
	TargetFolderID *string
	// OwnerType/OwnerID identify the member whose domain account the sync
	// signs in with, and who is recorded as the author of every synced doc.
	OwnerType string
	OwnerID   string
	// Token is the source's own personal access token, opened from storage for
	// the run. When it is set the sync never touches the owner's domain
	// account.
	Token string
	// Team is the ONES team the token belongs to. ONES tokens name no team, so
	// a token connection carries one explicitly.
	Team string
	// AppID names the application a Feishu or DingTalk source signs in with;
	// Token holds its secret.
	AppID string
}

// Connection modes a source can use.
const (
	ConnectionDirect = "direct"
	ConnectionRelay  = "relay"
)

// Link kinds stored in doc_sync_link.
const (
	KindDoc    = "doc"
	KindFolder = "folder"
)

// Node is one page in the remote tree.
type Node struct {
	ID        string
	ParentID  string
	Title     string
	UpdatedAt time.Time
	// Container marks a page kept only to preserve the hierarchy above a
	// selected page: it becomes a folder, never a doc.
	Container bool
}

// Page is one remote page body, already converted to Markdown. Asset
// references in the Markdown appear as kbsync-asset:<key> until the engine
// replaces them with the stored copy's URL.
type Page struct {
	ID        string
	Title     string
	Markdown  string
	UpdatedAt time.Time
}

// AssetData is one binary attachment fetched from the remote service.
type AssetData struct {
	Filename    string
	ContentType string
	Bytes       []byte
}

// Remote is one provider bound to a source. Implementations name the reads
// they need; the station behind Client performs them.
type Remote interface {
	Tree(ctx context.Context) ([]Node, error)
	Page(ctx context.Context, externalID string) (Page, error)
	// Asset fetches the bytes behind a kbsync-asset key.
	Asset(ctx context.Context, key string) (AssetData, error)
}

// Action names one native sync read the station implements for every provider.
const (
	ActionTeams  = "teams"
	ActionSpaces = "spaces"
	ActionTree   = "tree"
	ActionPage   = "page"
	ActionAsset  = "asset"
)

// Client asks the relay station behind a source for one sync read. The station
// owns the upstream protocol: adding a knowledge base platform is a station
// provider, not a new MCP server or adapter on the station.
type Client interface {
	Read(ctx context.Context, provider Provider, action string, args map[string]any) (json.RawMessage, error)
}

// AssetSink stores one fetched attachment and returns the URL a doc body
// should link to.
type AssetSink interface {
	SaveAsset(ctx context.Context, data AssetData) (string, error)
}

// NewRemote binds a provider implementation to one source.
func NewRemote(source Source, client Client) (Remote, error) {
	switch source.Provider {
	case ProviderConfluence:
		return &confluenceRemote{client: client, source: source}, nil
	case ProviderOnes:
		return &onesRemote{client: client, source: source}, nil
	case ProviderFeishu, ProviderDingtalk:
		return &hostedRemote{client: client, source: source}, nil
	default:
		return nil, fmt.Errorf("%w: %q", ErrUnsupportedProvider, source.Provider)
	}
}

// Link is the stored mapping between one remote page and the local doc or
// folder that mirrors it.
type Link struct {
	ExternalID       string
	ExternalParentID string
	Kind             string
	LocalID          string
	Title            string
	ContentHash      string
	RemoteUpdatedAt  time.Time
}

// Folder is one local folder write.
type Folder struct {
	ID         string
	ExternalID string
	ParentID   *string
	Title      string
}

// Doc is one local doc write.
type Doc struct {
	ID         string
	ExternalID string
	FolderID   *string
	Title      string
	Content    string
}

// Store persists the local side of a sync. The handler's implementation
// writes doc/doc_version/doc_revision exactly the way a member edit does.
type Store interface {
	Links(ctx context.Context, sourceID string) (map[string]Link, error)
	CreateFolder(ctx context.Context, folder Folder) (string, error)
	UpdateFolder(ctx context.Context, folder Folder) error
	CreateDoc(ctx context.Context, doc Doc) (string, error)
	UpdateDoc(ctx context.Context, doc Doc) error
	UpsertLink(ctx context.Context, sourceID string, link Link) error
	DeleteLink(ctx context.Context, sourceID, externalID, kind string) error
	DeleteDoc(ctx context.Context, docID string) error
	// DeleteFolder removes an empty folder and reports whether it is gone
	// after the call. A folder that still holds docs or sub-folders stays.
	DeleteFolder(ctx context.Context, folderID string) (bool, error)
}

// Result summarizes one run.
type Result struct {
	DocsCreated    int
	DocsUpdated    int
	DocsDeleted    int
	FoldersCreated int
	FoldersDeleted int
	AssetsSkipped  int
	Warnings       []string
}

// Failed reports whether the run could not finish everything; the caller
// records it as a partial run.
func (r Result) Failed() bool { return len(r.Warnings) > 0 }

// Engine runs one source's sync.
type Engine struct {
	Store Store
	Sink  AssetSink
}

const (
	maxNodes          = 5000
	maxPageMarkdown   = 2 << 20
	maxAssetsPerPage  = 200
	warningLimit      = 20
	folderDeleteTries = 8
)

// Run walks the remote tree and brings the local docs in line with it.
func (e *Engine) Run(ctx context.Context, source Source, remote Remote) (Result, error) {
	var result Result
	if e.Store == nil {
		return result, errors.New("sync store is not configured")
	}
	nodes, err := remote.Tree(ctx)
	if err != nil {
		return result, err
	}
	nodes = selectNodes(nodes, source.Selection)
	if len(nodes) > maxNodes {
		return result, fmt.Errorf("remote tree has %d pages; the limit is %d", len(nodes), maxNodes)
	}
	byID := make(map[string]Node, len(nodes))
	for _, node := range nodes {
		if node.ID != "" {
			byID[node.ID] = node
		}
	}
	links, err := e.Store.Links(ctx, source.ID)
	if err != nil {
		return result, err
	}

	// Folder representing a page that has children, keyed by the page id.
	folders := make(map[string]string)

	for _, node := range orderByDepth(nodes) {
		if ctx.Err() != nil {
			return result, ctx.Err()
		}
		if node.ID == "" || node.ID == source.RemoteRootID {
			// The configured root is a container, not a mirrored page.
			continue
		}
		if node.Container {
			// Kept only to carry selected pages; its children create the folder.
			continue
		}
		folderID, err := e.parentFolder(ctx, source, node, byID, links, folders, &result)
		if err != nil {
			result.warn(node, err)
			continue
		}
		page, err := remote.Page(ctx, node.ID)
		if err != nil {
			result.warn(node, err)
			continue
		}
		title := strings.TrimSpace(page.Title)
		if title == "" {
			title = strings.TrimSpace(node.Title)
		}
		if title == "" {
			title = "未命名页面"
		}
		markdown, skipped := e.inlineAssets(ctx, remote, page.Markdown)
		result.AssetsSkipped += skipped
		if len(markdown) > maxPageMarkdown {
			result.warn(node, fmt.Errorf("page body exceeds %d bytes", maxPageMarkdown))
			continue
		}
		hash := contentHash(title, markdown)
		key := linkKey(KindDoc, node.ID)
		existing, ok := links[key]
		if ok && existing.ContentHash == hash && existing.Title == title && existing.ExternalParentID == node.ParentID {
			continue
		}
		if ok {
			if err := e.Store.UpdateDoc(ctx, Doc{ID: existing.LocalID, ExternalID: node.ID, FolderID: folderID, Title: title, Content: markdown}); err != nil {
				result.warn(node, err)
				continue
			}
			result.DocsUpdated++
			existing.ContentHash = hash
			existing.Title = title
			existing.ExternalParentID = node.ParentID
			existing.RemoteUpdatedAt = page.UpdatedAt
			links[key] = existing
		} else {
			id, err := e.Store.CreateDoc(ctx, Doc{ExternalID: node.ID, FolderID: folderID, Title: title, Content: markdown})
			if err != nil {
				result.warn(node, err)
				continue
			}
			result.DocsCreated++
			links[key] = Link{ExternalID: node.ID, ExternalParentID: node.ParentID, Kind: KindDoc, LocalID: id, Title: title, ContentHash: hash, RemoteUpdatedAt: page.UpdatedAt}
		}
		if err := e.Store.UpsertLink(ctx, source.ID, links[key]); err != nil {
			result.warn(node, err)
		}
	}

	e.deleteMissing(ctx, source, byID, links, &result)
	return result, nil
}

// selectNodes narrows a remote tree to the pages a source mirrors. An empty
// selection keeps the whole tree. Ancestors of a selected page stay in the
// tree as containers so the remote hierarchy — and the folder structure built
// from it — survives a partial selection.
func selectNodes(nodes []Node, selection []string) []Node {
	wanted := make(map[string]bool, len(selection))
	for _, id := range selection {
		if id = strings.TrimSpace(id); id != "" {
			wanted[id] = true
		}
	}
	if len(wanted) == 0 {
		return nodes
	}
	byID := make(map[string]Node, len(nodes))
	for _, node := range nodes {
		byID[node.ID] = node
	}
	keep := make(map[string]bool, len(wanted))
	for id := range wanted {
		if _, ok := byID[id]; !ok {
			continue
		}
		seen := make(map[string]bool)
		for current := id; current != "" && !seen[current]; {
			seen[current] = true
			keep[current] = true
			parent := byID[current].ParentID
			if parent == "" || byID[parent].ID == "" {
				break
			}
			current = parent
		}
	}
	out := make([]Node, 0, len(keep))
	for _, node := range nodes {
		if !keep[node.ID] {
			continue
		}
		node.Container = !wanted[node.ID]
		out = append(out, node)
	}
	return out
}

// parentFolder returns the folder a page's doc belongs in: the source target
// folder at the top level, otherwise the folder of the page's parent.
func (e *Engine) parentFolder(ctx context.Context, source Source, node Node, byID map[string]Node, links map[string]Link, folders map[string]string, result *Result) (*string, error) {
	if node.ParentID == "" || node.ParentID == source.RemoteRootID {
		return source.TargetFolderID, nil
	}
	parent, ok := byID[node.ParentID]
	if !ok {
		return source.TargetFolderID, nil
	}
	id, err := e.ensurePageFolder(ctx, source, parent, byID, links, folders, result)
	if err != nil {
		return nil, err
	}
	return &id, nil
}

// ensurePageFolder returns the folder that holds one page's children,
// creating it (and its own ancestors' folders) on demand.
func (e *Engine) ensurePageFolder(ctx context.Context, source Source, node Node, byID map[string]Node, links map[string]Link, folders map[string]string, result *Result) (string, error) {
	if id, ok := folders[node.ID]; ok {
		return id, nil
	}
	parentID, err := e.parentFolder(ctx, source, node, byID, links, folders, result)
	if err != nil {
		return "", err
	}
	title := strings.TrimSpace(node.Title)
	if title == "" {
		title = "未命名页面"
	}
	key := linkKey(KindFolder, node.ID)
	if existing, ok := links[key]; ok {
		// Keep the folder in step with a renamed or moved remote page.
		if existing.Title != title || existing.ExternalParentID != node.ParentID {
			if err := e.Store.UpdateFolder(ctx, Folder{ID: existing.LocalID, ExternalID: node.ID, ParentID: parentID, Title: title}); err != nil {
				return "", err
			}
			existing.Title = title
			existing.ExternalParentID = node.ParentID
			links[key] = existing
			if err := e.Store.UpsertLink(ctx, source.ID, existing); err != nil {
				return "", err
			}
		}
		folders[node.ID] = existing.LocalID
		return existing.LocalID, nil
	}
	id, err := e.Store.CreateFolder(ctx, Folder{ExternalID: node.ID, ParentID: parentID, Title: title})
	if err != nil {
		return "", err
	}
	if result != nil {
		result.FoldersCreated++
	}
	links[key] = Link{ExternalID: node.ID, ExternalParentID: node.ParentID, Kind: KindFolder, LocalID: id, Title: title}
	if err := e.Store.UpsertLink(ctx, source.ID, links[key]); err != nil {
		return "", err
	}
	folders[node.ID] = id
	return id, nil
}

// inlineAssets downloads every asset a page references and rewrites its
// Markdown links to the stored copy. Assets that cannot be fetched are
// replaced by their link text so the body stays readable.
func (e *Engine) inlineAssets(ctx context.Context, remote Remote, markdown string) (string, int) {
	keys := AssetKeys(markdown)
	if len(keys) == 0 {
		return markdown, 0
	}
	urls := make(map[string]string, len(keys))
	skipped := 0
	for index, key := range keys {
		if index >= maxAssetsPerPage {
			skipped += len(keys) - index
			break
		}
		if e.Sink == nil {
			skipped++
			continue
		}
		data, err := remote.Asset(ctx, key)
		if err != nil || len(data.Bytes) == 0 {
			skipped++
			continue
		}
		url, err := e.Sink.SaveAsset(ctx, data)
		if err != nil || url == "" {
			skipped++
			continue
		}
		urls[key] = url
	}
	return RewriteAssetLinks(markdown, urls), skipped
}

// deleteMissing removes local docs (and now-empty folders) whose remote page
// is gone. Docs go first so their folders can become empty in the same run.
func (e *Engine) deleteMissing(ctx context.Context, source Source, byID map[string]Node, links map[string]Link, result *Result) {
	var folderLinks []Link
	for key, link := range links {
		if _, alive := byID[link.ExternalID]; alive {
			continue
		}
		if ctx.Err() != nil {
			result.Warnings = append(result.Warnings, ctx.Err().Error())
			return
		}
		switch link.Kind {
		case KindDoc:
			if err := e.Store.DeleteDoc(ctx, link.LocalID); err != nil {
				result.Warnings = append(result.Warnings, fmt.Sprintf("删除文档 %q 失败：%v", link.Title, err))
				continue
			}
			if err := e.Store.DeleteLink(ctx, source.ID, link.ExternalID, KindDoc); err != nil {
				result.Warnings = append(result.Warnings, fmt.Sprintf("清理文档映射 %q 失败：%v", link.Title, err))
				continue
			}
			delete(links, key)
			result.DocsDeleted++
		case KindFolder:
			folderLinks = append(folderLinks, link)
		}
	}
	// A folder can only go after its sub-folders, and the tree gives no order
	// between deleted branches: keep sweeping until a sweep deletes nothing.
	for attempt := 0; attempt < folderDeleteTries && len(folderLinks) > 0; attempt++ {
		var remaining []Link
		deleted := 0
		for _, link := range folderLinks {
			gone, err := e.Store.DeleteFolder(ctx, link.LocalID)
			if err != nil || !gone {
				if err != nil {
					result.Warnings = append(result.Warnings, fmt.Sprintf("删除目录 %q 失败：%v", link.Title, err))
				}
				remaining = append(remaining, link)
				continue
			}
			if err := e.Store.DeleteLink(ctx, source.ID, link.ExternalID, KindFolder); err != nil {
				result.Warnings = append(result.Warnings, fmt.Sprintf("清理目录映射 %q 失败：%v", link.Title, err))
			}
			delete(links, linkKey(KindFolder, link.ExternalID))
			result.FoldersDeleted++
			deleted++
		}
		folderLinks = remaining
		if deleted == 0 {
			break
		}
	}
}

func (r *Result) warn(node Node, err error) {
	if len(r.Warnings) >= warningLimit {
		return
	}
	title := strings.TrimSpace(node.Title)
	if title == "" {
		title = node.ID
	}
	r.Warnings = append(r.Warnings, fmt.Sprintf("%s：%v", title, err))
}

func linkKey(kind, externalID string) string { return kind + "\x00" + externalID }

func contentHash(title, markdown string) string {
	sum := sha256.Sum256([]byte(title + "\n" + markdown))
	return hex.EncodeToString(sum[:])
}

// orderByDepth sorts nodes parents-first so a folder exists before its
// children are placed. Pages whose parents are missing keep a stable order.
func orderByDepth(nodes []Node) []Node {
	byID := make(map[string]Node, len(nodes))
	for _, node := range nodes {
		byID[node.ID] = node
	}
	depth := make(map[string]int, len(nodes))
	var resolve func(id string, seen map[string]bool) int
	resolve = func(id string, seen map[string]bool) int {
		if d, ok := depth[id]; ok {
			return d
		}
		node, ok := byID[id]
		if !ok || seen[id] || node.ParentID == "" {
			depth[id] = 0
			return 0
		}
		seen[id] = true
		d := resolve(node.ParentID, seen) + 1
		depth[id] = d
		return d
	}
	for _, node := range nodes {
		resolve(node.ID, map[string]bool{})
	}
	ordered := make([]Node, len(nodes))
	copy(ordered, nodes)
	sort.SliceStable(ordered, func(i, j int) bool {
		di, dj := depth[ordered[i].ID], depth[ordered[j].ID]
		if di != dj {
			return di < dj
		}
		return ordered[i].Title < ordered[j].Title
	})
	return ordered
}
