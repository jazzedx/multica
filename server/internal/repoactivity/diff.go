package repoactivity

import (
	"strconv"
	"strings"
	"unicode/utf8"
)

func finish(f File) File {
	f.ID = Key(f.Path)
	if len(f.Patch) > maxPatch {
		end := maxPatch
		for end > 0 && !utf8.RuneStart(f.Patch[end]) {
			end--
		}
		f.Patch = f.Patch[:end]
		f.Truncated = true
	}
	return f
}
func pathLabel(s string) string {
	s = strings.TrimSuffix(s, "\t")
	if strings.HasPrefix(s, `"`) {
		if v, err := strconv.Unquote(s); err == nil {
			return v
		}
	}
	return s
}
func countPatch(patch string) (adds, dels int) {
	inHunk := false
	for line := range strings.SplitSeq(patch, "\n") {
		switch {
		case strings.HasPrefix(line, "@@ "):
			inHunk = true
		case inHunk && strings.HasPrefix(line, "+"):
			adds++
		case inHunk && strings.HasPrefix(line, "-"):
			dels++
		}
	}
	return
}
func splitDiff(raw string) ([]File, error) {
	out := []File{}
	if raw == "" {
		return out, nil
	}
	if !strings.HasPrefix(raw, "diff --git ") {
		return nil, ErrProvider
	}
	for raw != "" {
		part := raw
		raw = ""
		if at := strings.Index(part, "\ndiff --git "); at >= 0 {
			raw, part = part[at+1:], part[:at+1]
		}
		line, meta, _ := strings.Cut(part, "\n")
		header := strings.TrimPrefix(line, "diff --git ")
		split := strings.Index(header, " b/")
		if split < 0 {
			split = strings.Index(header, ` "b/`)
		}
		f := File{Status: "modified", Patch: part}
		if split >= 0 {
			f.Path = strings.TrimPrefix(pathLabel(header[split+1:]), "b/")
		}
		for line := range strings.SplitSeq(meta, "\n") {
			switch {
			case strings.HasPrefix(line, "@@ "):
				goto done
			case strings.HasPrefix(line, "new file mode "):
				f.Status = "added"
			case strings.HasPrefix(line, "deleted file mode "):
				f.Status = "removed"
			case strings.HasPrefix(line, "rename from "):
				f.Status, f.OldPath = "renamed", pathLabel(line[12:])
			case strings.HasPrefix(line, "rename to "):
				f.Path = pathLabel(line[10:])
			case strings.HasPrefix(line, "copy from "):
				f.Status, f.OldPath = "copied", pathLabel(line[10:])
			case strings.HasPrefix(line, "copy to "):
				f.Path = pathLabel(line[8:])
			case strings.HasPrefix(line, "--- ") && f.Status == "removed":
				f.Path = strings.TrimPrefix(pathLabel(line[4:]), "a/")
			case strings.HasPrefix(line, "+++ ") && line != "+++ /dev/null":
				f.Path = strings.TrimPrefix(pathLabel(line[4:]), "b/")
			case strings.HasPrefix(line, "Binary files ") || line == "GIT binary patch":
				f.Binary = true
			}
		}
	done:
		if f.Path == "" {
			return nil, ErrProvider
		}
		f.Additions, f.Deletions = countPatch(part)
		out = append(out, finish(f))
		if len(out) > 10000 {
			return nil, ErrLimited
		}
	}
	return out, nil
}
