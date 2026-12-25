package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/multica-ai/multica/server/internal/cli"
)

// The experience-feedback command group talks to the experience-feedback REST
// API under /api/workspaces/{workspaceID}/experience-feedback. Items are the
// optimization / problem / requirement posts submitted from the feedback page
// and handed over to agents on Multica.

var feedbackCmd = &cobra.Command{
	Use:   "feedback",
	Short: "Work with experience feedback items",
	Long: "Read, search and act on experience feedback items (problems, optimizations, requirements).\n\n" +
		"Every command is scoped to the current workspace (--workspace-id / MULTICA_WORKSPACE_ID). " +
		"Use --output json for machine-readable output; HTTP failures keep the tiered exit codes " +
		"(404 -> 4, 401/403 -> 3, 400/422 -> 5, network -> 2).",
	Example: `  # Dedupe first: search every page, then create only when the search is complete and empty
  $ multica feedback search "共享智能体 运行时" --output json
  #   -> {"query":"...","total":0,"complete":true,"items":[]}

  # The search came back complete and empty, so create with an explicit key
  $ multica feedback create --type requirement --title "共享智能体运行时" \
      --body-file ./body.md --scene feedback.hub --idempotency-key K --output json

  # A network failure left the outcome unknown: retry with the SAME key
  $ multica feedback create --type requirement --title "共享智能体运行时" \
      --body-file ./body.md --scene feedback.hub --idempotency-key K --output json

  # Never create on an incomplete search: a non-zero exit or "complete": false means inconclusive
  # Read and act on an existing item
  $ multica feedback get VERT-FEAT-12 --output json
  $ multica feedback transition VERT-FEAT-12 --action accept --to-status accepted
  $ multica feedback comment VERT-FEAT-12 --content-file ./reply.md`,
}

var feedbackListCmd = &cobra.Command{
	Use:   "list",
	Short: "List experience feedback items",
	Long: "List experience feedback items in the workspace, one page at a time.\n\n" +
		"Filters: --q (keyword), --search-in title|body|all, --type, --scene, --status (repeatable or comma-separated), " +
		"--reporter <user-id>, --handler <user-id>, --created-from and --created-to <YYYY-MM-DD> (whole days in this " +
		"machine's time zone, both included), --source <workspace-id> (the submitting workspace; the server ignores it for " +
		"viewers without feedback hub access and returns the unfiltered list). Use --all to walk every page.\n\n" +
		"Table columns: DISPLAY_ID, TYPE, STATUS, STATUS SINCE, TITLE, SCENE, CREATED, LINK. STATUS SINCE is the day the item " +
		"entered its current status (status_changed_at in JSON); it is empty when the server does not know. --output json returns the raw page: " +
		`{"items":[...],"total":N,"page":P,"page_size":S}.` + "\n\n" +
		"To check whether something already exists before creating it, prefer `multica feedback search <query> --output json`.",
	Example: `  # Pending and accepted requirements
  $ multica feedback list --type requirement --status pending,accepted --page-size 50

  # Everything submitted in one week, as JSON
  $ multica feedback list --created-from 2026-12-14 --created-to 2026-12-20 --all --output json

  # Every page, as JSON
  $ multica feedback list --all --output json`,
	RunE: runFeedbackList,
}

var feedbackSearchCmd = &cobra.Command{
	Use:   "search <query>",
	Short: "Search all experience feedback items (all pages)",
	Long: "Search experience feedback items across every page (page_size 50) by title and body.\n\n" +
		"Always sends search_in=all and walks pages until every matching item has been fetched. If any page " +
		"request fails the command fails with a non-zero exit code — the result is INCOMPLETE, never treat it as " +
		"\"no match\".\n\n" +
		"Takes the filters of `multica feedback list` except --q and --search-in. --source is ignored for viewers without feedback hub access.\n\n" +
		"--output json prints " + `{"query":...,"total":N,"complete":true,"items":[...]}` + ". An empty result exits 0.\n\n" +
		"Dedupe-then-create flow: run this first; only when it succeeds, prints complete:true, and items is empty, " +
		"call `multica feedback create ... --idempotency-key <K> --output json`. If the create fails with a network " +
		"error, retry with the SAME --idempotency-key.",
	Example: `  # Step 1: check whether the request already exists
  $ multica feedback search "共享智能体 运行时" --output json
  #   {"query":"共享智能体 运行时","total":0,"complete":true,"items":[]}

  # Step 2: only when complete:true and items is empty, create with a fixed key
  $ multica feedback create --type requirement --title "共享智能体运行时" \
      --body-file ./body.md --scene feedback.hub --idempotency-key K --output json

  # Step 3: network failure -> retry with the same key; the server replays instead of duplicating
  $ multica feedback create --type requirement --title "共享智能体运行时" \
      --body-file ./body.md --scene feedback.hub --idempotency-key K --output json`,
	Args: exactArgs(1),
	RunE: runFeedbackSearch,
}

var feedbackGetCmd = &cobra.Command{
	Use:   "get <ref>",
	Short: "Show one experience feedback item",
	Long: "Show an experience feedback item by display id (e.g. VERT-FEAT-12) or uuid.\n\n" +
		"The detail includes body, submitted_by, events and attachments. --output json passes the server " +
		"detail through unchanged; the table output prints everything a handler needs to act on the item.",
	Example: `  $ multica feedback get VERT-FEAT-12
  $ multica feedback get VERT-FEAT-12 --output json`,
	Args: exactArgs(1),
	RunE: runFeedbackGet,
}

var feedbackTypesCmd = &cobra.Command{
	Use:   "types",
	Short: "List feedback types and scenes",
	Long: "List the feedback types (type_key, label, id_prefix) and scenes (key, label, group) the workspace " +
		"accepts for `multica feedback create` and `multica feedback edit`.\n\n" +
		"Call this when you need a valid --type or --scene value.",
	Example: `  # Human-readable list of types and scenes
  $ multica feedback types

  # As JSON
  $ multica feedback types --output json`,
	RunE: runFeedbackTypes,
}

var feedbackCreateCmd = &cobra.Command{
	Use:   "create",
	Short: "Create an experience feedback item",
	Long: "Create an experience feedback item. --type, --title and --scene are required.\n\n" +
		"Put long bodies in a file and pass --body-file. --attach uploads local files first and sends their " +
		"attachment ids as attachment_ids; an idempotent replay removes retry uploads that duplicate an " +
		"already attached file instead of leaving them unbound.\n\n" +
		"ALWAYS pass --idempotency-key (the CLI generates one when omitted) and ALWAYS retry a network failure " +
		"with the SAME key: the server replays the request instead of creating a duplicate. The JSON output " +
		"includes idempotency_key and replayed so a caller can tell a fresh create from a replay.\n\n" +
		"Dedupe first: run `multica feedback search <query> --output json`; create only when it succeeds and " +
		"prints complete:true with an empty items list.",
	Example: `  # Dedupe, then create with a fixed key
  $ multica feedback search "共享智能体 运行时" --output json
  $ multica feedback create --type requirement --title "共享智能体运行时" \
      --body-file ./body.md --scene feedback.hub --idempotency-key K --output json

  # Attach a screenshot or log
  $ multica feedback create --type problem --title "提交按钮无响应" \
      --body "点击提交后页面无变化" --scene feedback.hub --attach ./shot.png --output json`,
	RunE: runFeedbackCreate,
}

var feedbackEditCmd = &cobra.Command{
	Use:   "edit <ref>",
	Short: "Edit a feedback item's type, scene, title or body",
	Long: "Change the type, scene, title or body without changing the original feedback ID or link.\n\n" +
		"The CLI fetches the current detail first and merges unchanged fields, because the server PUT requires " +
		"title, body and scene_key together. Pass --body or --body-file (not both). Passing no change flag is an error.",
	Example: `  $ multica feedback edit VERT-FEAT-12 --title "共享智能体运行时（更新）"
  $ multica feedback edit VERT-BUG-7 --type optimization --scene work.projects
  $ multica feedback edit VERT-FEAT-12 --body-file ./body.md --output json`,
	Args: exactArgs(1),
	RunE: runFeedbackEdit,
}

var feedbackCommentCmd = &cobra.Command{
	Use:   "comment <ref>",
	Short: "Post a comment on a feedback item",
	Long: "Post a comment on an experience feedback item. Pass exactly one of --content or --content-file; " +
		"prefer --content-file for anything longer than a line.",
	Example: `  $ multica feedback comment VERT-FEAT-12 --content "已确认，正在处理"
  $ multica feedback comment VERT-FEAT-12 --content-file ./reply.md --output json`,
	Args: exactArgs(1),
	RunE: runFeedbackComment,
}

var feedbackCommentsCmd = &cobra.Command{
	Use:   "comments <ref>",
	Short: "List comments on a feedback item",
	Long:  "List the comments on an experience feedback item, oldest first.",
	Example: `  $ multica feedback comments VERT-FEAT-12
  $ multica feedback comments VERT-FEAT-12 --output json`,
	Args: exactArgs(1),
	RunE: runFeedbackComments,
}

var feedbackAttachCmd = &cobra.Command{
	Use:     "attach <ref> <file>...",
	Short:   "Attach local files to a feedback item",
	Long:    "Upload each local file to /api/upload-file and bind it to the feedback item.",
	Example: `  $ multica feedback attach VERT-FEAT-12 ./shot.png ./log.txt`,
	Args:    minimumArgs(2),
	RunE:    runFeedbackAttach,
}

var feedbackTransitionCmd = &cobra.Command{
	Use:   "transition <ref>",
	Short: "Apply a status transition to a feedback item",
	Long: "Apply a transition to an experience feedback item. --action is required.\n\n" +
		"Optional: --to-status, --note, --handler-type member with --handler-id (a user id; a feedback is always handled by a person, never by an agent), and --issue to link the " +
		"primary issue (link_issue) or add or remove an additional one (add_issue, remove_issue). Read the item's available transitions first with `multica feedback get <ref> --output json` " +
		"(transitions[{to_status,action}]); the printed result lists what is available afterwards. " +
		"A non-empty --note is posted as your comment on the feedback, visible to everyone who can see it.",
	Example: `  $ multica feedback transition VERT-FEAT-12 --action accept --to-status accepted --note "开始处理"
  $ multica feedback transition VERT-FEAT-12 --action set_handler --handler-type member --handler-id <user-id>
  $ multica feedback transition VERT-FEAT-12 --action link_issue --issue ABC-123
  $ multica feedback transition VERT-FEAT-12 --action link_issue --issue ""
  $ multica feedback transition VERT-FEAT-12 --action add_issue --issue ABC-124
  $ multica feedback transition VERT-FEAT-12 --action remove_issue --issue ABC-124`,
	Args: exactArgs(1),
	RunE: runFeedbackTransition,
}

func init() {
	feedbackCmd.AddCommand(feedbackListCmd, feedbackSearchCmd, feedbackGetCmd, feedbackTypesCmd,
		feedbackCreateCmd, feedbackEditCmd, feedbackCommentCmd, feedbackCommentsCmd,
		feedbackAttachCmd, feedbackTransitionCmd)

	feedbackListCmd.Flags().String("q", "", "Keyword search")
	feedbackListCmd.Flags().String("search-in", "all", "Where to search: title, body or all")
	feedbackListCmd.Flags().Int("page", 1, "Page number to fetch")
	feedbackListCmd.Flags().Int("page-size", 20, "Items per page (the server caps it at 50)")
	feedbackListCmd.Flags().Bool("all", false, "Walk every page and print all matching items")
	feedbackListCmd.Flags().String("output", "table", "Output format: table or json")

	feedbackSearchCmd.Flags().String("output", "table", "Output format: table or json")

	feedbackGetCmd.Flags().String("output", "table", "Output format: table or json")
	feedbackTypesCmd.Flags().String("output", "table", "Output format: table or json")

	feedbackCreateCmd.Flags().String("type", "", "Feedback type key, from multica feedback types (required)")
	feedbackCreateCmd.Flags().String("title", "", "Title (required)")
	feedbackCreateCmd.Flags().String("body", "", "Body text")
	feedbackCreateCmd.Flags().String("body-file", "", "Read the body from a UTF-8 file")
	feedbackCreateCmd.Flags().String("scene", "", "Scene key, from multica feedback types (required)")
	feedbackCreateCmd.Flags().String("idempotency-key", "", "Key that makes resending safe: a retry with the same key replays the first request instead of creating a duplicate")
	feedbackCreateCmd.Flags().String("output", "table", "Output format: table or json")

	feedbackEditCmd.Flags().String("title", "", "New title")
	feedbackEditCmd.Flags().String("body", "", "New body text")
	feedbackEditCmd.Flags().String("body-file", "", "Read the new body from a UTF-8 file")
	feedbackEditCmd.Flags().String("scene", "", "New scene key")
	feedbackEditCmd.Flags().String("type", "", "New type key (problem, optimization, requirement)")
	feedbackEditCmd.Flags().String("output", "table", "Output format: table or json")

	feedbackCommentCmd.Flags().String("content", "", "Comment text")
	feedbackCommentCmd.Flags().String("content-file", "", "Read the comment from a UTF-8 file")
	feedbackCommentCmd.Flags().String("output", "table", "Output format: table or json")

	feedbackCommentsCmd.Flags().String("output", "table", "Output format: table or json")

	feedbackAttachCmd.Flags().String("output", "table", "Output format: table or json")

	feedbackTransitionCmd.Flags().String("action", "", "Transition action (required; see transitions in feedback get)")
	feedbackTransitionCmd.Flags().String("to-status", "", "Target status")
	feedbackTransitionCmd.Flags().String("note", "", "Note posted as a comment on the feedback, visible to everyone who can see it")
	feedbackTransitionCmd.Flags().String("handler-type", "", "Handler type: member, the only kind of handler (with --handler-id)")
	feedbackTransitionCmd.Flags().String("handler-id", "", "Handler user id (with --handler-type member)")
	feedbackTransitionCmd.Flags().String("issue", "", "Issue ID or identifier for link_issue, add_issue or remove_issue (link_issue: an empty string unlinks)")
	feedbackTransitionCmd.Flags().String("output", "table", "Output format: table or json")

	// Filters shared by list and search.
	for _, cmd := range []*cobra.Command{feedbackListCmd, feedbackSearchCmd} {
		cmd.Flags().String("type", "", "Filter by type key (problem, optimization, requirement)")
		cmd.Flags().String("scene", "", "Filter by scene key")
		cmd.Flags().StringSlice("status", nil, "Filter by status; repeat the flag or pass a comma-separated list")
		cmd.Flags().String("reporter", "", "Filter by reporter user id")
		cmd.Flags().String("handler", "", "Filter by handler user id")
		addFeedbackRangeFlags(cmd)
	}
	feedbackCreateCmd.Flags().StringArray("attach", nil, "Local file to attach (repeatable); each is uploaded first and sent in attachment_ids")
}

// feedbackClient resolves the API client and makes sure a workspace id is
// known, since every endpoint lives under /api/workspaces/{workspaceID}.
func feedbackClient(cmd *cobra.Command) (*cli.APIClient, error) {
	client, err := newAPIClient(cmd)
	if err != nil {
		return nil, err
	}
	if client.WorkspaceID == "" {
		id, err := requireWorkspaceID(cmd)
		if err != nil {
			return nil, err
		}
		client.WorkspaceID = id
	}
	return client, nil
}

// feedbackBasePath returns /api/workspaces/{workspaceID}/experience-feedback.
func feedbackBasePath(client *cli.APIClient) string {
	return "/api/workspaces/" + url.PathEscape(client.WorkspaceID) + "/experience-feedback"
}

func feedbackIntVal(m map[string]any, key string) int {
	switch v := m[key].(type) {
	case float64:
		return int(v)
	case int:
		return v
	case int64:
		return int(v)
	case string:
		n, _ := strconv.Atoi(v)
		return n
	}
	return 0
}

func feedbackMap(m map[string]any, key string) map[string]any {
	v, _ := m[key].(map[string]any)
	return v
}

func feedbackSlice(m map[string]any, key string) []any {
	v, _ := m[key].([]any)
	return v
}

func feedbackMapItems(m map[string]any, key string) []map[string]any {
	out := make([]map[string]any, 0)
	for _, raw := range feedbackSlice(m, key) {
		if item, ok := raw.(map[string]any); ok {
			out = append(out, item)
		}
	}
	return out
}

// feedbackPage is one validated page of the list/search response. Parsing is
// strict on purpose: a search that silently drops a malformed item, treats a
// short page as the end, or accepts a response missing its fields would look
// like "no match" and make a dedupe-then-create flow create a duplicate.
type feedbackPage struct {
	total    int
	page     int
	pageSize int
	items    []map[string]any
}

func feedbackIntStrict(v any) (int, bool) {
	switch n := v.(type) {
	case float64:
		if float64(int(n)) != n {
			return 0, false
		}
		return int(n), true
	case int:
		return n, true
	case int64:
		return int(n), true
	}
	return 0, false
}

// parseFeedbackPage validates one response page against the page that was
// requested. Every field the paging contract needs (total, page, page_size,
// items) must be present, each item must be an object with an id, and the
// response must describe the page that was asked for.
func parseFeedbackPage(resp map[string]any, wantPage, wantPageSize int) (feedbackPage, error) {
	if resp == nil {
		return feedbackPage{}, fmt.Errorf("empty response body")
	}
	totalRaw, ok := resp["total"]
	if !ok {
		return feedbackPage{}, fmt.Errorf("response has no total")
	}
	total, ok := feedbackIntStrict(totalRaw)
	if !ok || total < 0 {
		return feedbackPage{}, fmt.Errorf("response has an invalid total %v", totalRaw)
	}
	pageRaw, ok := resp["page"]
	if !ok {
		return feedbackPage{}, fmt.Errorf("response has no page")
	}
	page, ok := feedbackIntStrict(pageRaw)
	if !ok || page != wantPage {
		return feedbackPage{}, fmt.Errorf("response page %v does not match requested page %d", pageRaw, wantPage)
	}
	sizeRaw, ok := resp["page_size"]
	if !ok {
		return feedbackPage{}, fmt.Errorf("response has no page_size")
	}
	pageSize, ok := feedbackIntStrict(sizeRaw)
	if !ok || pageSize != wantPageSize {
		return feedbackPage{}, fmt.Errorf("response page_size %v does not match requested page_size %d", sizeRaw, wantPageSize)
	}
	rawItems, ok := resp["items"].([]any)
	if !ok {
		return feedbackPage{}, fmt.Errorf("response has no items array")
	}
	items := make([]map[string]any, 0, len(rawItems))
	for i, raw := range rawItems {
		item, ok := raw.(map[string]any)
		if !ok {
			return feedbackPage{}, fmt.Errorf("item %d is not an object", i)
		}
		id, _ := item["id"].(string)
		if strings.TrimSpace(id) == "" {
			return feedbackPage{}, fmt.Errorf("item %d has no id", i)
		}
		items = append(items, item)
	}
	return feedbackPage{total: total, page: page, pageSize: pageSize, items: items}, nil
}

// fetchFeedbackPage requests one page and validates its envelope.
func fetchFeedbackPage(ctx context.Context, client *cli.APIClient, basePath string, params url.Values, page, pageSize int) (feedbackPage, error) {
	params.Set("page", strconv.Itoa(page))
	params.Set("page_size", strconv.Itoa(pageSize))
	var resp map[string]any
	if err := client.GetJSON(ctx, basePath+"?"+params.Encode(), &resp); err != nil {
		return feedbackPage{}, err
	}
	parsed, err := parseFeedbackPage(resp, page, pageSize)
	if err != nil {
		return feedbackPage{}, fmt.Errorf("page %d is malformed: %w", page, err)
	}
	return parsed, nil
}

// collectFeedbackSearchItems walks every page of a search and refuses to
// return a partial result. Any failure, inconsistency or repeated id means
// the caller cannot conclude "no match" and must not create a duplicate.
func collectFeedbackSearchItems(ctx context.Context, client *cli.APIClient, basePath string, params url.Values, pageSize int) ([]map[string]any, int, error) {
	return collectFeedbackPages(ctx, client, basePath, params, 1, pageSize, "search feedback", `; do not treat this as "no match"`)
}

// collectFeedbackPages walks every page from startPage and refuses to return a
// partial result. total must stay stable across pages, ids must not repeat,
// the rows must not exceed total, and an empty page before total is reached is
// an error. Any failure leaves the result incomplete instead of silently
// shrinking it.
func collectFeedbackPages(ctx context.Context, client *cli.APIClient, basePath string, params url.Values, startPage, pageSize int, op, hint string) ([]map[string]any, int, error) {
	items := make([]map[string]any, 0)
	seen := make(map[string]struct{})
	total := -1
	for page := startPage; ; page++ {
		if page > startPage+1000 {
			return nil, 0, fmt.Errorf("%s: stopped after 1000 pages; the result is incomplete%s", op, hint)
		}
		pg, err := fetchFeedbackPage(ctx, client, basePath, params, page, pageSize)
		if err != nil {
			// Any page failure makes the whole result inconclusive: the caller
			// must never read a failure as "no match" and go create a duplicate.
			return nil, 0, fmt.Errorf("%s: page %d failed, result is incomplete%s: %w", op, page, hint, err)
		}
		if total < 0 {
			total = pg.total
		} else if pg.total != total {
			return nil, 0, fmt.Errorf("%s: page %d reported total %d, expected %d; result is incomplete%s", op, page, pg.total, total, hint)
		}
		if len(items)+len(pg.items) > total {
			return nil, 0, fmt.Errorf("%s: page %d returned more items than total %d; result is incomplete%s", op, page, total, hint)
		}
		for _, item := range pg.items {
			id, _ := item["id"].(string)
			if _, dup := seen[id]; dup {
				return nil, 0, fmt.Errorf("%s: page %d repeated item %s; result is incomplete%s", op, page, id, hint)
			}
			seen[id] = struct{}{}
			items = append(items, item)
		}
		if len(items) == total {
			break
		}
		if len(pg.items) == 0 {
			return nil, 0, fmt.Errorf("%s: page %d was empty before reaching total %d; result is incomplete%s", op, page, total, hint)
		}
	}
	return items, total, nil
}

// feedbackNestedName returns the display name of a nested actor object such as
// reporter, handler or submitted_by.
func feedbackNestedName(m map[string]any, key string) string {
	sub := feedbackMap(m, key)
	if sub == nil {
		return ""
	}
	return strVal(sub, "name")
}

// feedbackAddFilterParams adds the shared list/search filters to params.
func feedbackAddFilterParams(cmd *cobra.Command, params url.Values) error {
	if v, _ := cmd.Flags().GetString("q"); v != "" {
		params.Set("q", v)
	}
	if v, _ := cmd.Flags().GetString("type"); v != "" {
		params.Set("type_key", v)
	}
	if v, _ := cmd.Flags().GetString("scene"); v != "" {
		params.Set("scene_key", v)
	}
	if statuses, _ := cmd.Flags().GetStringSlice("status"); len(statuses) > 0 {
		flat := make([]string, 0, len(statuses))
		for _, s := range statuses {
			for _, part := range strings.Split(s, ",") {
				if part = strings.TrimSpace(part); part != "" {
					flat = append(flat, part)
				}
			}
		}
		if len(flat) > 0 {
			params.Set("statuses", strings.Join(flat, ","))
		}
	}
	if v, _ := cmd.Flags().GetString("reporter"); v != "" {
		params.Set("reporter_user_id", v)
	}
	if v, _ := cmd.Flags().GetString("handler"); v != "" {
		params.Set("handler_id", v)
	}
	return feedbackAddRangeParams(cmd, params, time.Local)
}

func feedbackItemRow(item map[string]any) []string {
	return []string{
		strVal(item, "display_id"),
		strVal(item, "type_key"),
		strVal(item, "status"),
		feedbackShortDate(strVal(item, "status_changed_at")),
		strVal(item, "title"),
		strVal(item, "scene_key"),
		feedbackShortDate(strVal(item, "created_at")),
		strVal(item, "url"),
	}
}

var feedbackListHeaders = []string{"DISPLAY_ID", "TYPE", "STATUS", "STATUS SINCE", "TITLE", "SCENE", "CREATED", "LINK"}

func feedbackPrintItemRows(items []map[string]any) {
	rows := make([][]string, 0, len(items))
	for _, item := range items {
		rows = append(rows, feedbackItemRow(item))
	}
	cli.PrintTable(os.Stdout, feedbackListHeaders, rows)
}

func feedbackTransitionsText(item map[string]any) string {
	parts := make([]string, 0)
	for _, raw := range feedbackSlice(item, "transitions") {
		t, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		action := strVal(t, "action")
		to := strVal(t, "to_status")
		if action != "" && to != "" {
			parts = append(parts, action+" -> "+to)
		} else if action != "" {
			parts = append(parts, action)
		} else if to != "" {
			parts = append(parts, "-> "+to)
		}
	}
	return strings.Join(parts, ", ")
}

func runFeedbackList(cmd *cobra.Command, _ []string) error {
	client, err := feedbackClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	params := url.Values{}
	if err := feedbackAddFilterParams(cmd, params); err != nil {
		return err
	}
	searchIn, _ := cmd.Flags().GetString("search-in")
	if searchIn == "" {
		searchIn = "all"
	}
	params.Set("search_in", searchIn)

	page, _ := cmd.Flags().GetInt("page")
	if page < 1 {
		page = 1
	}
	pageSize, _ := cmd.Flags().GetInt("page-size")
	if pageSize < 1 {
		pageSize = 20
	}
	// The server caps page_size at 50; clamp here too so --all pages line up
	// with what the server returns and the JSON output reports the real size.
	if pageSize > 50 {
		pageSize = 50
	}
	all, _ := cmd.Flags().GetBool("all")

	basePath := feedbackBasePath(client)
	items := make([]map[string]any, 0)
	total := 0
	if all {
		var err error
		items, total, err = collectFeedbackPages(ctx, client, basePath, params, page, pageSize, "list feedback", "")
		if err != nil {
			return err
		}
	} else {
		params.Set("page", strconv.Itoa(page))
		params.Set("page_size", strconv.Itoa(pageSize))
		var resp map[string]any
		if err := client.GetJSON(ctx, basePath+"?"+params.Encode(), &resp); err != nil {
			return fmt.Errorf("list feedback: %w", err)
		}
		items = feedbackMapItems(resp, "items")
		total = feedbackIntVal(resp, "total")
		if size, ok := feedbackIntStrict(resp["page_size"]); ok && size > 0 {
			pageSize = size
		}
	}

	output, _ := cmd.Flags().GetString("output")
	if output == "json" {
		return cli.PrintJSON(os.Stdout, map[string]any{
			"items":     items,
			"total":     total,
			"page":      page,
			"page_size": pageSize,
		})
	}
	if len(items) == 0 {
		fmt.Fprintln(os.Stdout, "No feedback items.")
		return nil
	}
	feedbackPrintItemRows(items)
	return nil
}

func runFeedbackSearch(cmd *cobra.Command, args []string) error {
	query := args[0]
	client, err := feedbackClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	params := url.Values{}
	if err := feedbackAddFilterParams(cmd, params); err != nil {
		return err
	}
	params.Set("q", query)
	params.Set("search_in", "all")

	basePath := feedbackBasePath(client)
	const searchPageSize = 50
	items, total, err := collectFeedbackSearchItems(ctx, client, basePath, params, searchPageSize)
	if err != nil {
		return err
	}

	output, _ := cmd.Flags().GetString("output")
	if output == "json" {
		return cli.PrintJSON(os.Stdout, map[string]any{
			"query":    query,
			"total":    total,
			"complete": true,
			"items":    items,
		})
	}
	if len(items) == 0 {
		fmt.Fprintf(os.Stdout, "No feedback matches %q.\n", query)
		return nil
	}
	feedbackPrintItemRows(items)
	return nil
}

func runFeedbackGet(cmd *cobra.Command, args []string) error {
	client, err := feedbackClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	var detail map[string]any
	if err := client.GetJSON(ctx, feedbackBasePath(client)+"/"+url.PathEscape(args[0]), &detail); err != nil {
		return fmt.Errorf("get feedback: %w", err)
	}
	output, _ := cmd.Flags().GetString("output")
	if output == "json" {
		return cli.PrintJSON(os.Stdout, detail)
	}
	printFeedbackDetail(detail)
	return nil
}

func printFeedbackDetail(detail map[string]any) {
	w := os.Stdout
	fmt.Fprintf(w, "Display ID:    %s\n", strVal(detail, "display_id"))
	if id := strVal(detail, "id"); id != "" {
		fmt.Fprintf(w, "ID:            %s\n", id)
	}
	fmt.Fprintf(w, "Type:          %s\n", strVal(detail, "type_key"))
	fmt.Fprintf(w, "Status:        %s\n", strVal(detail, "status"))
	fmt.Fprintf(w, "Title:         %s\n", strVal(detail, "title"))
	fmt.Fprintf(w, "Scene:         %s\n", strVal(detail, "scene_key"))
	if link := strVal(detail, "url"); link != "" {
		fmt.Fprintf(w, "Link:          %s\n", link)
	}
	fmt.Fprintf(w, "Reporter:      %s\n", feedbackNestedName(detail, "reporter"))
	fmt.Fprintf(w, "Handler:       %s\n", feedbackNestedName(detail, "handler"))
	fmt.Fprintf(w, "Submitted by:  %s\n", feedbackNestedName(detail, "submitted_by"))
	if linked := feedbackMap(detail, "linked_issue"); linked != nil {
		issue := strVal(linked, "identifier")
		if issue == "" {
			issue = strVal(linked, "id")
		}
		fmt.Fprintf(w, "Linked issue:  %s\n", issue)
	} else {
		fmt.Fprintf(w, "Linked issue:  -\n")
	}
	if transitions := feedbackTransitionsText(detail); transitions != "" {
		fmt.Fprintf(w, "Transitions:   %s\n", transitions)
	}
	fmt.Fprintln(w, "Body:")
	fmt.Fprintln(w, strVal(detail, "body"))

	events := feedbackMapItems(detail, "events")
	fmt.Fprintln(w, "\nEvents:")
	if len(events) == 0 {
		fmt.Fprintln(w, "  (none)")
	} else {
		rows := make([][]string, 0, len(events))
		for _, e := range events {
			actor := strVal(e, "actor_name")
			if actor == "" {
				actor = strVal(e, "actor_id")
			}
			rows = append(rows, []string{
				strVal(e, "id"),
				strVal(e, "kind"),
				actor,
				strVal(e, "from_status"),
				strVal(e, "to_status"),
				strVal(e, "created_at"),
			})
		}
		cli.PrintTable(w, []string{"ID", "KIND", "ACTOR", "FROM", "TO", "CREATED"}, rows)
	}

	attachments := feedbackMapItems(detail, "attachments")
	fmt.Fprintln(w, "\nAttachments:")
	if len(attachments) == 0 {
		fmt.Fprintln(w, "  (none)")
	} else {
		rows := make([][]string, 0, len(attachments))
		for _, a := range attachments {
			rows = append(rows, []string{
				strVal(a, "id"),
				strVal(a, "filename"),
				strVal(a, "content_type"),
				strVal(a, "size_bytes"),
				strVal(a, "created_at"),
			})
		}
		cli.PrintTable(w, []string{"ID", "FILENAME", "TYPE", "SIZE", "CREATED"}, rows)
	}
}

func runFeedbackTypes(cmd *cobra.Command, _ []string) error {
	client, err := feedbackClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	var resp map[string]any
	if err := client.GetJSON(ctx, feedbackBasePath(client)+"/types", &resp); err != nil {
		return fmt.Errorf("list feedback types: %w", err)
	}
	output, _ := cmd.Flags().GetString("output")
	if output == "json" {
		return cli.PrintJSON(os.Stdout, resp)
	}
	types := feedbackMapItems(resp, "types")
	if len(types) == 0 {
		fmt.Fprintln(os.Stdout, "No feedback types.")
	} else {
		rows := make([][]string, 0, len(types))
		for _, t := range types {
			rows = append(rows, []string{strVal(t, "type_key"), strVal(t, "label"), strVal(t, "id_prefix")})
		}
		cli.PrintTable(os.Stdout, []string{"TYPE_KEY", "LABEL", "ID_PREFIX"}, rows)
	}
	scenes := feedbackMapItems(resp, "scenes")
	if len(scenes) > 0 {
		rows := make([][]string, 0, len(scenes))
		for _, s := range scenes {
			rows = append(rows, []string{strVal(s, "key"), strVal(s, "label"), strVal(s, "group")})
		}
		fmt.Fprintln(os.Stdout, "")
		cli.PrintTable(os.Stdout, []string{"SCENE_KEY", "LABEL", "GROUP"}, rows)
	}
	return nil
}

// feedbackBodyFlag reads --body / --body-file, rejecting both being given.
func feedbackBodyFlag(cmd *cobra.Command) (body string, hasBody bool, err error) {
	flagName := "body"
	file, _ := cmd.Flags().GetString(flagName + "-file")
	if cmd.Flags().Changed(flagName) && file != "" {
		return "", false, fmt.Errorf("pass only one of --%s and --%s-file", flagName, flagName)
	}
	if file != "" {
		data, err := os.ReadFile(file)
		if err != nil {
			return "", false, fmt.Errorf("read --%s-file: %w", flagName, err)
		}
		return string(data), true, nil
	}
	if cmd.Flags().Changed(flagName) {
		v, _ := cmd.Flags().GetString(flagName)
		return v, true, nil
	}
	return "", false, nil
}

// feedbackUploadFile uploads one local file and returns its attachment id.
func feedbackUploadFile(client *cli.APIClient, path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("read attachment %s: %w", path, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), cli.AtLeastAPITimeout(60*time.Second))
	defer cancel()
	id, _, err := client.UploadFileWithURL(ctx, data, filepath.Base(path))
	if err != nil {
		return "", fmt.Errorf("upload %s: %w", path, err)
	}
	if id == "" {
		return "", fmt.Errorf("upload %s: server returned no attachment id", path)
	}
	return id, nil
}

func feedbackRandomKey() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate idempotency key: %w", err)
	}
	return hex.EncodeToString(buf), nil
}

func runFeedbackCreate(cmd *cobra.Command, _ []string) error {
	typeKey, _ := cmd.Flags().GetString("type")
	title, _ := cmd.Flags().GetString("title")
	scene, _ := cmd.Flags().GetString("scene")
	if strings.TrimSpace(typeKey) == "" {
		return fmt.Errorf("--type is required: see `multica feedback types`")
	}
	if strings.TrimSpace(title) == "" {
		return fmt.Errorf("--title is required")
	}
	if strings.TrimSpace(scene) == "" {
		return fmt.Errorf("--scene is required: see `multica feedback types`")
	}
	body, _, err := feedbackBodyFlag(cmd)
	if err != nil {
		return err
	}
	key, _ := cmd.Flags().GetString("idempotency-key")
	if key == "" {
		key, err = feedbackRandomKey()
		if err != nil {
			return err
		}
	}

	client, err := feedbackClient(cmd)
	if err != nil {
		return err
	}

	attachmentIDs := make([]string, 0)
	if files, _ := cmd.Flags().GetStringArray("attach"); len(files) > 0 {
		for _, path := range files {
			id, err := feedbackUploadFile(client, path)
			if err != nil {
				return err
			}
			attachmentIDs = append(attachmentIDs, id)
		}
	}

	payload := map[string]any{
		"type_key":  typeKey,
		"title":     title,
		"body":      body,
		"scene_key": scene,
	}
	if len(attachmentIDs) > 0 {
		payload["attachment_ids"] = attachmentIDs
	}

	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	var resp map[string]any
	if _, err := client.PostJSONWithHeaders(ctx, feedbackBasePath(client), payload, map[string]string{"Idempotency-Key": key}, &resp); err != nil {
		return fmt.Errorf("create feedback (retry with --idempotency-key %s to avoid a duplicate): %w", key, err)
	}
	if resp == nil {
		resp = map[string]any{}
	}
	if strVal(resp, "idempotency_key") == "" {
		resp["idempotency_key"] = key
	}
	replayed, _ := resp["replayed"].(bool)
	resp["replayed"] = replayed

	output, _ := cmd.Flags().GetString("output")
	if output == "json" {
		return cli.PrintJSON(os.Stdout, resp)
	}
	displayID := strVal(resp, "display_id")
	fmt.Fprintf(os.Stdout, "Display ID:      %s\n", displayID)
	if id := strVal(resp, "id"); id != "" {
		fmt.Fprintf(os.Stdout, "ID:              %s\n", id)
	}
	fmt.Fprintf(os.Stdout, "Status:          %s\n", strVal(resp, "status"))
	if link := strVal(resp, "url"); link != "" {
		fmt.Fprintf(os.Stdout, "Link:            %s\n", link)
	}
	fmt.Fprintf(os.Stdout, "Replayed:        %v\n", replayed)
	fmt.Fprintf(os.Stdout, "Idempotency key: %s\n", strVal(resp, "idempotency_key"))
	if displayID != "" {
		fmt.Fprintf(os.Stdout, "Next:            multica feedback get %s\n", displayID)
	}
	return nil
}

func runFeedbackEdit(cmd *cobra.Command, args []string) error {
	ref := args[0]
	titleNew, _ := cmd.Flags().GetString("title")
	sceneNew, _ := cmd.Flags().GetString("scene")
	bodyNew, bodySet, err := feedbackBodyFlag(cmd)
	if err != nil {
		return err
	}
	titleSet := cmd.Flags().Changed("title")
	sceneSet := cmd.Flags().Changed("scene")
	typeSet := cmd.Flags().Changed("type")
	typeKey, _ := cmd.Flags().GetString("type")
	typeKey = strings.TrimSpace(typeKey)
	if typeSet && typeKey == "" {
		return fmt.Errorf("--type must not be empty")
	}
	if !titleSet && !sceneSet && !typeSet && !bodySet {
		return fmt.Errorf("nothing to edit: pass --title, --body/--body-file, --type or --scene")
	}

	client, err := feedbackClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	basePath := feedbackBasePath(client)
	var current map[string]any
	if err := client.GetJSON(ctx, basePath+"/"+url.PathEscape(ref), &current); err != nil {
		return fmt.Errorf("get feedback before edit: %w", err)
	}
	// The server PUT requires title, body and scene_key together, so merge the
	// unchanged fields from the detail we just fetched.
	title := strVal(current, "title")
	if titleSet {
		if strings.TrimSpace(titleNew) == "" {
			return fmt.Errorf("--title must not be empty")
		}
		title = titleNew
	}
	body := strVal(current, "body")
	if bodySet {
		body = bodyNew
	}
	scene := strVal(current, "scene_key")
	if sceneSet {
		if strings.TrimSpace(sceneNew) == "" {
			return fmt.Errorf("--scene must not be empty")
		}
		scene = sceneNew
	}

	payload := map[string]any{"title": title, "body": body, "scene_key": scene}
	if typeSet {
		payload["type_key"] = typeKey
	}
	var item map[string]any
	if err := client.PutJSON(ctx, basePath+"/"+url.PathEscape(ref), payload, &item); err != nil {
		return fmt.Errorf("edit feedback: %w", err)
	}
	if typeSet && strVal(item, "type_key") != typeKey {
		return fmt.Errorf("the server did not apply the requested feedback type")
	}
	output, _ := cmd.Flags().GetString("output")
	if output == "json" {
		return cli.PrintJSON(os.Stdout, item)
	}
	feedbackPrintItemRows([]map[string]any{item})
	return nil
}

// feedbackContentFlag reads exactly one of --content / --content-file.
func feedbackContentFlag(cmd *cobra.Command) (string, error) {
	content, _ := cmd.Flags().GetString("content")
	file, _ := cmd.Flags().GetString("content-file")
	if content != "" && file != "" {
		return "", fmt.Errorf("pass only one of --content and --content-file")
	}
	if file != "" {
		data, err := os.ReadFile(file)
		if err != nil {
			return "", fmt.Errorf("read --content-file: %w", err)
		}
		return string(data), nil
	}
	if strings.TrimSpace(content) == "" {
		return "", fmt.Errorf("one of --content or --content-file is required")
	}
	return content, nil
}

func runFeedbackComment(cmd *cobra.Command, args []string) error {
	content, err := feedbackContentFlag(cmd)
	if err != nil {
		return err
	}
	client, err := feedbackClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	var comment map[string]any
	if err := client.PostJSON(ctx, feedbackBasePath(client)+"/"+url.PathEscape(args[0])+"/comments", map[string]any{"content": content}, &comment); err != nil {
		return fmt.Errorf("comment on feedback: %w", err)
	}
	output, _ := cmd.Flags().GetString("output")
	if output == "json" {
		return cli.PrintJSON(os.Stdout, comment)
	}
	author := strVal(comment, "author_name")
	if author == "" {
		author = strVal(comment, "author_id")
	}
	fmt.Fprintf(os.Stdout, "Comment posted: %s\n", strVal(comment, "id"))
	fmt.Fprintf(os.Stdout, "Author: %s\nCreated: %s\n", author, strVal(comment, "created_at"))
	fmt.Fprintln(os.Stdout, strVal(comment, "content"))
	return nil
}

func runFeedbackComments(cmd *cobra.Command, args []string) error {
	client, err := feedbackClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	var resp map[string]any
	if err := client.GetJSON(ctx, feedbackBasePath(client)+"/"+url.PathEscape(args[0])+"/comments", &resp); err != nil {
		return fmt.Errorf("list feedback comments: %w", err)
	}
	output, _ := cmd.Flags().GetString("output")
	if output == "json" {
		return cli.PrintJSON(os.Stdout, resp)
	}
	comments := feedbackMapItems(resp, "items")
	if len(comments) == 0 {
		fmt.Fprintln(os.Stdout, "No comments.")
		return nil
	}
	rows := make([][]string, 0, len(comments))
	for _, c := range comments {
		author := strVal(c, "author_name")
		if author == "" {
			author = strVal(c, "author_id")
		}
		rows = append(rows, []string{strVal(c, "id"), author, strVal(c, "created_at"), strVal(c, "content")})
	}
	cli.PrintTable(os.Stdout, []string{"ID", "AUTHOR", "CREATED", "CONTENT"}, rows)
	return nil
}

func runFeedbackAttach(cmd *cobra.Command, args []string) error {
	ref := args[0]
	files := args[1:]
	client, err := feedbackClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	basePath := feedbackBasePath(client)
	attachments := make([]map[string]any, 0, len(files))
	for _, path := range files {
		id, err := feedbackUploadFile(client, path)
		if err != nil {
			return err
		}
		var att map[string]any
		if err := client.PostJSON(ctx, basePath+"/"+url.PathEscape(ref)+"/attachments", map[string]any{"attachment_id": id}, &att); err != nil {
			return fmt.Errorf("attach %s to feedback: %w", path, err)
		}
		attachments = append(attachments, att)
	}
	output, _ := cmd.Flags().GetString("output")
	if output == "json" {
		return cli.PrintJSON(os.Stdout, map[string]any{"attachments": attachments})
	}
	rows := make([][]string, 0, len(attachments))
	for _, a := range attachments {
		rows = append(rows, []string{strVal(a, "id"), strVal(a, "filename"), strVal(a, "content_type"), strVal(a, "size_bytes"), strVal(a, "created_at")})
	}
	cli.PrintTable(os.Stdout, []string{"ID", "FILENAME", "TYPE", "SIZE", "CREATED"}, rows)
	return nil
}

func runFeedbackTransition(cmd *cobra.Command, args []string) error {
	action, _ := cmd.Flags().GetString("action")
	action = strings.TrimSpace(action)
	if action == "" {
		return fmt.Errorf("--action is required: read the item's transitions with `multica feedback get <ref> --output json`")
	}
	payload := map[string]any{"action": action}
	if v, _ := cmd.Flags().GetString("to-status"); v != "" {
		payload["to_status"] = v
	}
	if v, _ := cmd.Flags().GetString("note"); v != "" {
		payload["note"] = v
	}
	handlerType, _ := cmd.Flags().GetString("handler-type")
	handlerID, _ := cmd.Flags().GetString("handler-id")
	if handlerType == "agent" {
		return fmt.Errorf("--handler-type agent is not supported: a feedback is handled by a person; pass --handler-type member with a user id")
	}
	if handlerType != "" && handlerType != "member" {
		return fmt.Errorf("--handler-type must be member")
	}
	if handlerID != "" && handlerType == "" {
		return fmt.Errorf("--handler-type is required when --handler-id is set")
	}
	if handlerType != "" && handlerID == "" {
		return fmt.Errorf("--handler-id is required when --handler-type is set")
	}
	if handlerType != "" {
		payload["handler_type"] = handlerType
		payload["handler_id"] = handlerID
	}
	switch action {
	case "link_issue":
		if !cmd.Flags().Changed("issue") {
			return fmt.Errorf("--issue is required for link_issue (pass an empty string to unlink)")
		}
	case "add_issue", "remove_issue":
		// Additional links name one issue each; only link_issue can unlink.
		if v, _ := cmd.Flags().GetString("issue"); strings.TrimSpace(v) == "" {
			return fmt.Errorf("--issue with an issue ID or identifier is required for %s", action)
		}
	}
	if cmd.Flags().Changed("issue") {
		v, _ := cmd.Flags().GetString("issue")
		switch {
		case action != "link_issue" && action != "add_issue" && action != "remove_issue":
			return fmt.Errorf("--issue is only used with --action link_issue, add_issue or remove_issue")
		case v != "" && strings.TrimSpace(v) == "":
			return fmt.Errorf("--issue needs an issue ID or identifier (link_issue also accepts an empty string to unlink)")
		}
		payload["issue_id"] = strings.TrimSpace(v)
	}

	client, err := feedbackClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	var item map[string]any
	if err := client.PostJSON(ctx, feedbackBasePath(client)+"/"+url.PathEscape(args[0])+"/transitions", payload, &item); err != nil {
		return fmt.Errorf("transition feedback: %w", err)
	}
	output, _ := cmd.Flags().GetString("output")
	if output == "json" {
		return cli.PrintJSON(os.Stdout, item)
	}
	fmt.Fprintf(os.Stdout, "Display ID: %s\n", strVal(item, "display_id"))
	fmt.Fprintf(os.Stdout, "Status:     %s\n", strVal(item, "status"))
	if t := feedbackTransitionsText(item); t != "" {
		fmt.Fprintf(os.Stdout, "Available transitions: %s\n", t)
	} else {
		fmt.Fprintln(os.Stdout, "Available transitions: (none)")
	}
	return nil
}
