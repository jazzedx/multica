package externalwiki

import (
	"fmt"
	"net/url"
	"strings"
)

// Feishu docx blocks converted to Markdown. A document is a flat list of
// blocks linked by parent/children; rendering walks the tree from the document
// block so the body keeps the order an author sees.

// feishuTextStyle is the inline formatting one text run carries.
type feishuTextStyle struct {
	bold, italic, strike, underline, code bool
	link                                  string
}

// feishuBlocksToMarkdown renders one document. Image and file blocks become
// asset placeholders the sync engine replaces with the stored copy; every
// token they reference is reported as an attachment so the engine can fetch it.
func feishuBlocksToMarkdown(items []map[string]any, documentID string) (string, []Attachment) {
	byID := make(map[string]map[string]any, len(items))
	order := make([]string, 0, len(items))
	for _, block := range items {
		id := text(block["block_id"])
		if id == "" {
			continue
		}
		byID[id] = block
		order = append(order, id)
	}
	attachments := make([]Attachment, 0, 8)
	visited := make(map[string]bool, len(items))
	var render func(id string, depth int) []string
	render = func(id string, depth int) []string {
		block, ok := byID[id]
		if !ok || visited[id] || depth > 12 {
			return nil
		}
		visited[id] = true
		lines, own := feishuBlockLine(block, depth, &attachments)
		for _, childID := range blockChildren(block) {
			lines = append(lines, render(childID, depth+1)...)
		}
		if own && len(lines) > 0 && !strings.HasPrefix(lines[0], "```") {
			lines = append(lines, "")
		}
		return lines
	}

	var lines []string
	if root, ok := byID[documentID]; ok {
		for _, childID := range blockChildren(root) {
			lines = append(lines, render(childID, 0)...)
		}
	}
	// A document whose root block is absent or empty still renders every block
	// once, in the order the API returned them.
	for _, id := range order {
		if !visited[id] {
			lines = append(lines, render(id, 0)...)
		}
	}
	markdown := strings.TrimSpace(strings.Join(collapseBlankLines(lines), "\n"))
	return markdown, attachments
}

// feishuBlockLine renders one block's own line. The bool reports whether the
// block stands alone as a paragraph, which decides whether a blank line
// follows it.
func feishuBlockLine(block map[string]any, depth int, attachments *[]Attachment) ([]string, bool) {
	kind, _ := number(block["block_type"])
	switch int(kind) {
	case 2: // text
		return feishuRichLines(block, "text", ""), true
	case 3, 4, 5, 6, 7, 8, 9, 10, 11: // heading1..9
		level := int(kind) - 2
		return feishuRichLines(block, fmt.Sprintf("heading%d", level), strings.Repeat("#", level)+" "), true
	case 12: // bullet
		return feishuRichLines(block, "bullet", "- "), false
	case 13: // ordered
		sequence := "1"
		if list, ok := block["ordered"].(map[string]any); ok {
			if style, ok := list["style"].(map[string]any); ok {
				if value := text(style["sequence"]); value != "" {
					sequence = value
				}
			}
		}
		return feishuRichLines(block, "ordered", sequence+". "), false
	case 14: // code
		body := feishuPlainText(block, "code")
		language := ""
		if code, ok := block["code"].(map[string]any); ok {
			if style, ok := code["style"].(map[string]any); ok {
				language = feishuCodeLanguage(style["language"])
			}
		}
		return []string{"```" + language, body, "```"}, true
	case 15: // quote
		return prefixLines(feishuRichLines(block, "quote", ""), "> "), true
	case 17: // todo
		done := false
		if todo, ok := block["todo"].(map[string]any); ok {
			if style, ok := todo["style"].(map[string]any); ok {
				done = style["done"] == true
			}
		}
		mark := "- [ ] "
		if done {
			mark = "- [x] "
		}
		return feishuRichLines(block, "todo", mark), false
	case 22: // divider
		return []string{"---"}, true
	case 27: // image
		image, _ := block["image"].(map[string]any)
		token := text(image["token"])
		if token == "" || !ValidID(token) {
			return nil, false
		}
		*attachments = append(*attachments, Attachment{ID: token, Filename: token, ContentType: "image/png"})
		return []string{fmt.Sprintf("![图片](%s%s)", AssetPlaceholderPrefix, "image:"+token)}, true
	case 23: // file
		file, _ := block["file"].(map[string]any)
		token := text(file["token"])
		name := text(file["name"])
		if token == "" || !ValidID(token) {
			return nil, false
		}
		if name == "" {
			name = token
		}
		*attachments = append(*attachments, Attachment{ID: token, Filename: clip(name, 255)})
		return []string{fmt.Sprintf("[%s](%s%s)", name, AssetPlaceholderPrefix, "file:"+token)}, true
	case 19, 24, 25, 31, 32, 34, 35: // containers: their children carry the text
		return nil, false
	case 18, 30, 21, 29: // bitable, sheet, diagram, mindnote
		return []string{"> 该内容块（类型 " + fmt.Sprint(int(kind)) + "）暂不支持同步。"}, true
	}
	return feishuRichLines(block, feishuBlockKey(int(kind)), ""), true
}

// blockChildren reads a block's ordered child ids; a leaf block has none.
func blockChildren(block map[string]any) []string {
	raw, ok := block["children"].([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		if id, ok := item.(string); ok && id != "" {
			out = append(out, id)
		}
	}
	return out
}

// feishuBlockKey maps a block type to the property name the payload uses.
func feishuBlockKey(kind int) string {
	switch kind {
	case 16: // callout uses its own key
		return "callout"
	}
	return ""
}

// feishuRichLines renders the elements of one rich-text block.
func feishuRichLines(block map[string]any, key, prefix string) []string {
	body := feishuPlainText(block, key)
	lines := strings.Split(body, "\n")
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		out = append(out, prefix+line)
	}
	return out
}

// feishuPlainText renders a block's elements as inline Markdown.
func feishuPlainText(block map[string]any, key string) string {
	payload, ok := block[key].(map[string]any)
	if !ok {
		return ""
	}
	elements, _ := payload["elements"].([]any)
	var builder strings.Builder
	for _, element := range elements {
		builder.WriteString(feishuElement(element))
	}
	return builder.String()
}

// feishuElement renders one inline element with its own marks.
func feishuElement(element any) string {
	entry, ok := element.(map[string]any)
	if !ok {
		return ""
	}
	if run, ok := entry["text_run"].(map[string]any); ok {
		content := text(run["content"])
		if content == "" {
			return ""
		}
		return feishuMarks(content, run["text_element_style"])
	}
	if mention, ok := entry["mention_doc"].(map[string]any); ok {
		title := text(mention["title"])
		if title == "" {
			title = "文档"
		}
		if raw := text(mention["url"]); raw != "" {
			if link, err := url.QueryUnescape(raw); err == nil {
				if parsed, err := url.Parse(link); err == nil && (parsed.Scheme == "http" || parsed.Scheme == "https") && parsed.Host != "" {
					return "[" + title + "](" + parsed.String() + ")"
				}
			}
		}
		return title
	}
	if equation, ok := entry["equation"].(map[string]any); ok {
		if content := text(equation["content"]); content != "" {
			return "`" + content + "`"
		}
	}
	return ""
}

// feishuMarks applies one text run's formatting.
func feishuMarks(content string, raw any) string {
	style, ok := raw.(map[string]any)
	if !ok {
		return content
	}
	flags := feishuTextStyle{
		bold:      style["bold"] == true,
		italic:    style["italic"] == true,
		strike:    style["strikethrough"] == true,
		underline: style["underline"] == true,
		code:      style["inline_code"] == true,
	}
	if link, ok := style["link"].(map[string]any); ok {
		flags.link = text(link["url"])
	}
	out := content
	if flags.code {
		out = "`" + out + "`"
	}
	if flags.bold {
		out = "**" + out + "**"
	}
	if flags.italic {
		out = "*" + out + "*"
	}
	if flags.strike {
		out = "~~" + out + "~~"
	}
	if flags.link != "" {
		if decoded, err := url.QueryUnescape(flags.link); err == nil {
			flags.link = decoded
		}
		if parsed, err := url.Parse(flags.link); err == nil && (parsed.Scheme == "http" || parsed.Scheme == "https") && parsed.Host != "" {
			out = "[" + out + "](" + parsed.String() + ")"
		}
	}
	return out
}

// feishuCodeLanguage names a code block's language from Feishu's enum. Unknown
// values render as a plain fence.
func feishuCodeLanguage(raw any) string {
	code, ok := number(raw)
	if !ok {
		return ""
	}
	switch int(code) {
	case 1:
		return "plaintext"
	case 2:
		return "abap"
	case 3:
		return "ada"
	case 4:
		return "apache"
	case 5:
		return "apex"
	case 6:
		return "assembly"
	case 7:
		return "bash"
	case 8:
		return "csharp"
	case 9:
		return "cpp"
	case 10:
		return "c"
	case 11:
		return "cobol"
	case 12:
		return "css"
	case 13:
		return "coffeescript"
	case 14:
		return "d"
	case 15:
		return "dart"
	case 16:
		return "delphi"
	case 17:
		return "django"
	case 18:
		return "dockerfile"
	case 19:
		return "erlang"
	case 20:
		return "fortran"
	case 21:
		return "foxpro"
	case 22:
		return "go"
	case 23:
		return "groovy"
	case 24:
		return "html"
	case 25:
		return "htmlbars"
	case 26:
		return "http"
	case 27:
		return "haskell"
	case 28:
		return "json"
	case 29:
		return "java"
	case 30:
		return "javascript"
	case 31:
		return "julia"
	case 32:
		return "kotlin"
	case 33:
		return "latex"
	case 34:
		return "lisp"
	case 35:
		return "lua"
	case 36:
		return "matlab"
	case 37:
		return "makefile"
	case 38:
		return "markdown"
	case 39:
		return "nginx"
	case 40:
		return "objectivec"
	case 41:
		return "openedge"
	case 42:
		return "php"
	case 43:
		return "perl"
	case 44:
		return "postscript"
	case 45:
		return "powershell"
	case 46:
		return "prolog"
	case 47:
		return "protobuf"
	case 48:
		return "python"
	case 49:
		return "r"
	case 50:
		return "rst"
	case 51:
		return "ruby"
	case 52:
		return "rust"
	case 53:
		return "sas"
	case 54:
		return "scss"
	case 55:
		return "sql"
	case 56:
		return "scala"
	case 57:
		return "scheme"
	case 58:
		return "scratch"
	case 59:
		return "shell"
	case 60:
		return "swift"
	case 61:
		return "thrift"
	case 62:
		return "typescript"
	case 63:
		return "vbscript"
	case 64:
		return "vb"
	case 65:
		return "xml"
	case 66:
		return "yaml"
	case 67:
		return "cmake"
	case 68:
		return "diff"
	case 69:
		return "gherkin"
	case 70:
		return "graphql"
	case 71:
		return "glsl"
	case 72:
		return "properties"
	case 73:
		return "solidity"
	case 74:
		return "toml"
	}
	return ""
}

// AssetPlaceholderPrefix is the marker the sync engine replaces with a stored
// attachment's URL.
const AssetPlaceholderPrefix = "kbsync-asset:"

// prefixLines prefixes every non-empty line, for quotes.
func prefixLines(lines []string, prefix string) []string {
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		if strings.TrimSpace(line) == "" {
			out = append(out, strings.TrimRight(prefix, " "))
			continue
		}
		out = append(out, prefix+line)
	}
	return out
}

// collapseBlankLines removes runs of blank lines so a converted document does
// not carry the spacing of its block tree.
func collapseBlankLines(lines []string) []string {
	out := make([]string, 0, len(lines))
	blank := 0
	for _, line := range lines {
		if strings.TrimSpace(line) == "" {
			blank++
			if blank > 1 {
				continue
			}
			out = append(out, "")
			continue
		}
		blank = 0
		out = append(out, line)
	}
	return out
}
