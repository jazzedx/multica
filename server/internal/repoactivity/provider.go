package repoactivity

import (
	"context"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	// coAuthorTrailer matches a Co-authored-by trailer line of a commit
	// message, case-insensitively, whatever follows the colon.
	coAuthorTrailer = regexp.MustCompile(`(?i)^co-authored-by:\s*(.*)$`)
	// aiCoAuthorMarker is what such a trailer names when an AI assistant
	// co-authored the commit. The marker only says "some AI helped"; whether
	// it went through this workspace's agents is what the origin decides
	// (VTX-160).
	aiCoAuthorMarker = regexp.MustCompile(`(?i)claude|codex|gemini|gpt|copilot|cursor|deepseek|qwen|glm|aider|vertex-agent|@vertex-ai`)
)

type stats struct {
	Additions *int `json:"additions"`
	Deletions *int `json:"deletions"`
}
type gitIdentity struct {
	Name  string    `json:"name"`
	Email string    `json:"email"`
	Date  time.Time `json:"date"`
}
type wireCommit struct {
	Parents []struct {
		SHA string `json:"sha"`
	} `json:"parents"`
	ParentIDs     []string  `json:"parent_ids"`
	SHA           string    `json:"sha"`
	ID            string    `json:"id"`
	Message       string    `json:"message"`
	AuthorName    string    `json:"author_name"`
	AuthorEmail   string    `json:"author_email"`
	CommittedDate time.Time `json:"committed_date"`
	Commit        struct {
		Message   string      `json:"message"`
		Author    gitIdentity `json:"author"`
		Committer gitIdentity `json:"committer"`
	} `json:"commit"`
	Stats stats `json:"stats"`
	Files []struct {
		Filename         string  `json:"filename"`
		PreviousFilename string  `json:"previous_filename"`
		Status           string  `json:"status"`
		Additions        int     `json:"additions"`
		Deletions        int     `json:"deletions"`
		Patch            *string `json:"patch"`
	} `json:"files"`
}

func (r wireCommit) commit(provider string) (Commit, error) {
	v := Commit{SHA: r.SHA, Author: r.Commit.Author.Name, AuthorEmail: r.Commit.Author.Email, CommittedAt: r.Commit.Committer.Date, Attribution: "unattributed"}
	for _, parent := range r.Parents {
		v.Parents = append(v.Parents, parent.SHA)
	}
	msg := r.Commit.Message
	if provider == "gitlab" {
		v.Parents = r.ParentIDs
		v.SHA, v.Author, v.AuthorEmail, v.CommittedAt, msg = r.ID, r.AuthorName, r.AuthorEmail, r.CommittedDate, r.Message
	}
	if !SHA.MatchString(v.SHA) || v.CommittedAt.IsZero() {
		return v, ErrProvider
	}
	v.Subject, _, _ = strings.Cut(msg, "\n")
	for _, raw := range strings.Split(msg, "\n") {
		line := strings.TrimSpace(raw)
		if strings.EqualFold(line, "Co-authored-by: vertex-agent <dev@vertex-ai>") {
			v.Attribution = "unknown_agent"
		}
		if trailer := coAuthorTrailer.FindStringSubmatch(line); trailer != nil && aiCoAuthorMarker.MatchString(trailer[1]) {
			v.AICoAuthored = true
		}
	}
	v.Additions, v.Deletions = r.Stats.Additions, r.Stats.Deletions
	return v, nil
}

type pullRef struct {
	Ref  string `json:"ref"`
	SHA  string `json:"sha"`
	Repo struct {
		FullName string `json:"full_name"`
	} `json:"repo"`
}
type wireMerge struct {
	Number          int       `json:"number"`
	IID             int       `json:"iid"`
	Title           string    `json:"title"`
	CreatedAt       time.Time `json:"created_at"`
	MergedAt        time.Time `json:"merged_at"`
	Merged          bool      `json:"merged"`
	ClosedAt        time.Time `json:"closed_at"`
	UpdatedAt       time.Time `json:"updated_at"`
	MergeBase       string    `json:"merge_base"`
	MergeCommitSHA  string    `json:"merge_commit_sha"`
	SquashCommitSHA string    `json:"squash_commit_sha"`
	SHA             string    `json:"sha"`
	TargetBranch    string    `json:"target_branch"`
	SourceBranch    string    `json:"source_branch"`
	SourceProjectID int       `json:"source_project_id"`
	TargetProjectID int       `json:"target_project_id"`
	Head            pullRef   `json:"head"`
	Base            pullRef   `json:"base"`
	User            struct {
		Login string `json:"login"`
	} `json:"user"`
	Author struct {
		Username string `json:"username"`
	} `json:"author"`
}

func (r wireMerge) merge(provider string) Merge {
	v := Merge{
		Number: r.Number, Title: r.Title, CreatedAt: r.CreatedAt, MergedAt: r.MergedAt,
		SHA: r.MergeCommitSHA, Author: r.User.Login, Attribution: "unattributed",
	}
	v.TargetBranch = r.Base.Ref
	v.baseSHA = r.MergeBase
	v.sourceTip = r.Head.SHA
	if r.Head.Repo.FullName != "" && r.Head.Repo.FullName == r.Base.Repo.FullName {
		v.Head, v.Branch = r.Head.SHA, r.Head.Ref
	}
	if provider == "gitea" || provider == "forgejo" {
		if v.MergedAt.IsZero() && r.Merged {
			if !r.ClosedAt.IsZero() {
				v.MergedAt = r.ClosedAt
			} else if !r.UpdatedAt.IsZero() {
				v.MergedAt = r.UpdatedAt
			}
		}
	}
	if provider == "gitlab" {
		v.TargetBranch = r.TargetBranch
		v.squash = r.SquashCommitSHA != "" && (r.MergeCommitSHA == "" || r.MergeCommitSHA == r.SquashCommitSHA)
		v.sourceTip = r.SHA
		v.Number, v.Author = r.IID, r.Author.Username
		if v.SHA == "" {
			v.SHA = r.SquashCommitSHA
		}
		if v.SHA == "" {
			v.SHA = r.SHA
		}
		if r.TargetProjectID != 0 && r.SourceProjectID == r.TargetProjectID {
			v.Head, v.Branch = r.SHA, r.SourceBranch
		}
	}
	if !SHA.MatchString(v.SHA) {
		v.SHA = ""
	}
	return v
}
func (c Client) commitPath(sha string) string {
	switch c.Provider {
	case "gitlab":
		return "/repository/commits/" + sha
	case "github":
		return "/commits/" + sha
	default:
		return "/git/commits/" + sha
	}
}
func (c Client) commitAt(ctx context.Context, sha string) (Commit, error) {
	if !SHA.MatchString(sha) {
		return Commit{}, ErrMissing
	}
	var row wireCommit
	q := url.Values{"stat": {"true"}}
	if c.Provider == "gitea" || c.Provider == "forgejo" {
		// Without these this endpoint embeds the commit's entire file list, and
		// a large snapshot commit pushes that past the response limit.
		q.Set("files", "false")
		q.Set("verification", "false")
	}
	_, err := c.json(ctx, c.commitPath(sha), q, &row)
	if err != nil {
		return Commit{}, err
	}
	v, err := row.commit(c.Provider)
	if err == nil && v.SHA != sha {
		return Commit{}, ErrMissing
	}
	return v, err
}
func (c Client) mergeStats(ctx context.Context, v *Merge, cached map[string]Commit) error {
	// A two-parent merge or squash has its own landing commit. Its first-parent
	// delta is what actually reached the target, including conflict resolution.
	// For a fast-forward the landing SHA is only the last commit in a series.
	if SHA.MatchString(v.sourceTip) && v.SHA != "" && v.sourceTip != v.SHA {
		commit, found := cached[v.SHA]
		if !found {
			var err error
			commit, err = c.commitAt(ctx, v.SHA)
			if err != nil {
				return err
			}
		}
		if commit.Attribution == "unknown_agent" {
			v.Attribution = "unknown_agent"
		}
		if commit.statsKnown() && (len(commit.Parents) > 1 || v.squash || (SHA.MatchString(v.baseSHA) && len(commit.Parents) == 1 && v.baseSHA == commit.Parents[0])) {
			v.StatsSource = "landing_commit"
			v.Additions, v.Deletions = commit.Additions, commit.Deletions
			return nil
		}
	}
	v.StatsSource = "pull_request_diff"
	n := strconv.Itoa(v.Number)
	var files []File
	var err error
	switch c.Provider {
	case "github":
		var pr stats
		_, err := c.json(ctx, "/pulls/"+n, nil, &pr)
		v.Additions, v.Deletions = pr.Additions, pr.Deletions
		return err
	case "gitlab":
		var partial bool
		files, partial, err = c.labDiff(ctx, "/merge_requests/"+n+"/diffs")
		if partial {
			return nil
		}
	default:
		var raw []byte
		raw, _, err = c.read(ctx, "/pulls/"+n+".diff", nil)
		if err == nil {
			files, err = splitDiff(string(raw))
		}
	}
	if err == ErrLimited {
		return nil
	}
	if err != nil {
		return err
	}
	for _, f := range files {
		if f.incomplete {
			return nil
		}
	}
	adds, dels := totalFileLines(files)
	v.Additions, v.Deletions = &adds, &dels
	return nil
}

func totalFileLines(files []File) (adds, dels int) {
	for _, f := range files {
		adds += f.Additions
		dels += f.Deletions
	}
	return
}
func (c Client) Detail(ctx context.Context, sha string) (Detail, error) {
	if c.SSH != nil {
		for _, row := range c.SSH.Commits {
			if row.SHA == sha {
				return Detail{Commit: row, Files: []File{}, Partial: true}, nil
			}
		}
		return Detail{}, ErrMissing
	}
	d := Detail{Files: []File{}}
	if !SHA.MatchString(sha) {
		return d, ErrMissing
	}
	if c.Provider == "github" {
		for p := 1; p <= maxPages; p++ {
			var row wireCommit
			h, err := c.json(ctx, c.commitPath(sha), c.page(p), &row)
			if err != nil {
				return d, err
			}
			if p == 1 {
				d.Commit, err = row.commit(c.Provider)
				if err != nil || d.Commit.SHA != sha {
					return d, ErrProvider
				}
			}
			if len(row.Files) > providerPage {
				return d, ErrLimited
			}
			for _, r := range row.Files {
				f := File{Path: r.Filename, OldPath: r.PreviousFilename, Status: r.Status, Additions: r.Additions, Deletions: r.Deletions}
				if r.Patch != nil {
					f.Patch = *r.Patch
				} else if r.Additions+r.Deletions > 0 {
					f.Truncated = true
				} else {
					f.Binary = r.Status != "renamed"
				}
				d.Files = append(d.Files, finish(f))
			}
			if !hasNext(h, len(row.Files)) {
				break
			}
			if p == maxPages {
				d.Partial = true
			}
		}
		return d, nil
	}
	var err error
	d.Commit, err = c.commitAt(ctx, sha)
	if err != nil {
		return d, err
	}
	if c.Provider == "gitlab" {
		d.Files, d.Partial, err = c.labDiff(ctx, c.commitPath(sha)+"/diff")
		return d, err
	}
	raw, _, err := c.read(ctx, c.commitPath(sha)+".diff", nil)
	if err != nil {
		return d, err
	}
	// Gitea can render a root commit with git show's log header before
	// the patch. Verify that header against the requested commit. Message
	// lines are indented, whereas a real file header starts at column one.
	patch := string(raw)
	if strings.HasPrefix(patch, "commit "+sha+"\n") {
		_, tail, found := strings.Cut(patch, "\ndiff --git ")
		if found {
			patch = "diff --git " + tail
		} else if d.Commit.statsKnown() && *d.Commit.Additions == 0 && *d.Commit.Deletions == 0 && !strings.Contains(patch, "\ndiff ") {
			patch = ""
		}
	}
	d.Files, err = splitDiff(patch)
	if err == nil && !d.Commit.statsKnown() {
		adds, dels := totalFileLines(d.Files)
		if d.Commit.Additions == nil {
			d.Commit.Additions = &adds
		}
		if d.Commit.Deletions == nil {
			d.Commit.Deletions = &dels
		}
	}
	return d, err
}
func (c Client) labDiff(ctx context.Context, path string) ([]File, bool, error) {
	files := []File{}
	for p := 1; p <= maxPages; p++ {
		var rows []struct {
			Old       string `json:"old_path"`
			New       string `json:"new_path"`
			Diff      string `json:"diff"`
			Added     bool   `json:"new_file"`
			Removed   bool   `json:"deleted_file"`
			Renamed   bool   `json:"renamed_file"`
			Collapsed bool   `json:"collapsed"`
			TooLarge  bool   `json:"too_large"`
		}
		headers, err := c.json(ctx, path, c.page(p), &rows)
		if err != nil {
			return nil, false, err
		}
		if len(rows) > providerPage {
			return nil, false, ErrLimited
		}
		for _, r := range rows {
			f := File{Path: r.New, Patch: r.Diff, Status: "modified", Truncated: r.TooLarge || r.Collapsed}
			switch {
			case r.Renamed:
				f.Status, f.OldPath = "renamed", r.Old
			case r.Added:
				f.Status = "added"
			case r.Removed:
				f.Status = "removed"
			}
			f.Additions, f.Deletions = countPatch(f.Patch)
			f.Binary = strings.HasPrefix(f.Patch, "Binary files ") || strings.Contains(f.Patch, "GIT binary patch")
			if f.Patch == "" && !r.Renamed {
				f.Truncated = true
			}
			f.incomplete = f.Truncated
			files = append(files, finish(f))
		}
		if !hasNext(headers, len(rows)) {
			return files, false, nil
		}
	}
	return files, true, nil
}

// Associated resolves a provider-owned PR reference to the delivered branch. A
// commit may exist before it is merged or outside a dashboard date range.
func (c Client) Associated(ctx context.Context, sha string) ([]Merge, error) {
	if c.SSH != nil {
		return []Merge{}, nil
	}
	if !SHA.MatchString(sha) {
		return nil, ErrMissing
	}
	var refs []wireMerge
	var err error
	switch c.Provider {
	case "github":
		_, err = c.json(ctx, "/commits/"+sha+"/pulls", c.page(1), &refs)
	case "gitlab":
		_, err = c.json(ctx, "/repository/commits/"+sha+"/merge_requests", c.page(1), &refs)
	default:
		var row wireMerge
		_, err = c.json(ctx, "/commits/"+sha+"/pull", nil, &row)
		refs = []wireMerge{row}
	}
	if err == ErrMissing {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if len(refs) > providerPage {
		return nil, ErrLimited
	}
	out := []Merge{}
	for _, r := range refs {
		m := r.merge(c.Provider)
		if m.Branch != "" && m.Number > 0 {
			out = append(out, m)
		}
	}
	return out, nil
}

// PullCommits lists the original hashes from the hosting service. Rewritten
// hashes and the patch contents cannot establish identity by themselves.
func (c Client) PullCommits(ctx context.Context, number int) ([]string, bool, error) {
	if number <= 0 {
		return nil, false, ErrMissing
	}
	path := "/pulls/" + strconv.Itoa(number) + "/commits"
	if c.Provider == "gitlab" {
		path = "/merge_requests/" + strconv.Itoa(number) + "/commits"
	}
	ids := []string{}
	for p := 1; p <= maxPages; p++ {
		q := c.page(p)
		if c.Provider == "gitea" || c.Provider == "forgejo" {
			q.Set("files", "false")
			q.Set("verification", "false")
		}
		var rows []struct {
			SHA string `json:"sha"`
			ID  string `json:"id"`
		}
		headers, err := c.json(ctx, path, q, &rows)
		if err != nil {
			return nil, false, err
		}
		if len(rows) > providerPage {
			return nil, false, ErrLimited
		}
		for _, row := range rows {
			sha := row.SHA
			if c.Provider == "gitlab" {
				sha = row.ID
			}
			if !SHA.MatchString(sha) {
				return nil, false, ErrProvider
			}
			ids = append(ids, sha)
		}
		if !hasNext(headers, len(rows)) {
			return ids, false, nil
		}
	}
	return ids, true, nil
}
