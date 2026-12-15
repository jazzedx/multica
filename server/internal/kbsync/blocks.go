package kbsync

import (
	"encoding/json"
	"strings"
)

// onesBlock is the part of an ONES collaboration block this converter reads.
// ONES stores a page as a flat block list whose text runs carry an "insert"
// string; richer blocks (images, files, tables) add their own fields.
//
// Text arrives in several shapes depending on the block kind and the ONES
// version: a run list, a plain string, or a list of strings. Every shape is
// accepted, because a body the converter cannot read silently became a doc
// with a title and no content.
type onesBlock struct {
	ID       string             `json:"id"`
	Type     string             `json:"type"`
	Level    int                `json:"level"`
	Language string             `json:"language"`
	Content  onesText           `json:"content"`
	URL      string             `json:"url"`
	Src      string             `json:"src"`
	Href     string             `json:"href"`
	Filename string             `json:"filename"`
	Name     string             `json:"name"`
	Alt      string             `json:"alt"`
	Text     onesText           `json:"text"`
	Contents onesText           `json:"contents"`
	Children []onesBlock        `json:"children"`
	Rows     [][]onesTableCell  `json:"rows"`
}

// onesTableCell is one table cell: ONES writes cells as strings in some
// versions and as text runs in others.
type onesTableCell struct {
	value string
}

func (c *onesTableCell) UnmarshalJSON(data []byte) error {
	c.value = ""
	var plain string
	if json.Unmarshal(data, &plain) == nil {
		c.value = plain
		return nil
	}
	var runs onesText
	if err := json.Unmarshal(data, &runs); err != nil {
		return nil
	}
	c.value = runs.String()
	return nil
}

// onesText is the text of one block, whatever shape it arrived in.
type onesText struct {
	runs []string
}

func (t *onesText) UnmarshalJSON(data []byte) error {
	t.runs = nil
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		return nil
	}
	var plain string
	if json.Unmarshal(data, &plain) == nil {
		t.runs = []string{plain}
		return nil
	}
	var values []any
	if json.Unmarshal(data, &values) != nil {
		// An object (for example {"text": "..."}) is read for the first string
		// field that carries text.
		var object map[string]any
		if json.Unmarshal(data, &object) != nil {
			return nil
		}
		for _, key := range []string{"insert", "text", "content", "value", "plain_text"} {
			if value, ok := object[key].(string); ok && value != "" {
				t.runs = append(t.runs, value)
			}
		}
		return nil
	}
	for _, value := range values {
		switch item := value.(type) {
		case string:
			t.runs = append(t.runs, item)
		case map[string]any:
			for _, key := range []string{"insert", "text", "content", "value", "plain_text"} {
				if text, ok := item[key].(string); ok && text != "" {
					t.runs = append(t.runs, text)
					break
				}
			}
		}
	}
	return nil
}

// String joins the runs in order.
func (t onesText) String() string {
	return strings.TrimSpace(strings.Join(t.runs, ""))
}

// OnesBlocksToMarkdown converts an ONES page body (a JSON document carrying
// "blocks") into Markdown. Unknown block types keep their text so a new block
// kind never drops a page's content silently. A body whose shapes this
// converter does not recognise still yields its text: a page that synced as a
// bare title loses the content the member came for, which is worse than a
// plain-text body.
func OnesBlocksToMarkdown(content json.RawMessage) string {
	var document struct {
		Blocks []onesBlock `json:"blocks"`
	}
	if len(content) == 0 || json.Unmarshal(content, &document) != nil {
		return onesPlainText(content)
	}
	var b strings.Builder
	writeOnesBlocks(&b, document.Blocks)
	markdown := normalizeMarkdown(b.String())
	if strings.TrimSpace(markdown) == "" {
		// The blocks parsed but carried no text this converter knows: fall back
		// to every human string in the document rather than dropping it.
		return onesPlainText(content)
	}
	return markdown
}

// onesPlainText extracts the readable strings of an unrecognised ONES body, in
// document order. Only the fields ONES uses for page text are read, so ids,
// colours and style keys never end up in the body.
func onesPlainText(content json.RawMessage) string {
	var document any
	if len(content) == 0 || json.Unmarshal(content, &document) != nil {
		var plain string
		if json.Unmarshal(content, &plain) == nil {
			return normalizeMarkdown(plain)
		}
		return ""
	}
	var lines []string
	collectOnesText(document, &lines)
	return normalizeMarkdown(strings.Join(lines, "\n\n"))
}

// onesTextKeys are the fields whose strings are page text.
var onesTextKeys = []string{"insert", "text", "content", "value", "plain_text"}

func collectOnesText(value any, lines *[]string) {
	switch item := value.(type) {
	case string:
		if trimmed := strings.TrimSpace(item); trimmed != "" && !looksLikeOnesID(trimmed) {
			*lines = append(*lines, trimmed)
		}
	case []any:
		for _, entry := range item {
			collectOnesText(entry, lines)
		}
	case map[string]any:
		// Read this node's own text fields before descending, so a block's
		// text keeps its place in the document order.
		found := false
		for _, key := range onesTextKeys {
			if text, ok := item[key].(string); ok && strings.TrimSpace(text) != "" {
				*lines = append(*lines, strings.TrimSpace(text))
				found = true
				break
			}
		}
		for key, entry := range item {
			if found && onesTextKey(key) {
				continue
			}
			if key == "id" || key == "type" || key == "language" || key == "color" || key == "style" {
				continue
			}
			switch entry.(type) {
			case []any, map[string]any:
				collectOnesText(entry, lines)
			}
		}
	}
}

func onesTextKey(key string) bool {
	for _, candidate := range onesTextKeys {
		if key == candidate {
			return true
		}
	}
	return false
}

// looksLikeOnesID keeps identifiers out of the fallback body: a lone
// alphanumeric token with no spaces is far more likely an id than prose.
func looksLikeOnesID(value string) bool {
	if len(value) < 16 || len(value) > 128 || strings.ContainsAny(value, " \t") {
		return false
	}
	for _, char := range value {
		if !(char >= 'a' && char <= 'z' || char >= 'A' && char <= 'Z' || char >= '0' && char <= '9' || char == '-' || char == '_') {
			return false
		}
	}
	return true
}

func writeOnesBlocks(b *strings.Builder, blocks []onesBlock) {
	for _, block := range blocks {
		writeOnesBlock(b, block)
	}
}

func writeOnesBlock(b *strings.Builder, block onesBlock) {
	kind := strings.ToLower(strings.TrimSpace(block.Type))
	text := onesBlockText(block)
	switch kind {
	case "heading", "header", "title":
		level := block.Level
		if level < 1 || level > 6 {
			level = 2
		}
		if text != "" {
			b.WriteString(strings.Repeat("#", level) + " " + text + "\n\n")
		}
	case "bulleted_list_item", "bulleted-list", "bullet_list", "unordered_list_item", "ul":
		if text != "" {
			b.WriteString("- " + text + "\n")
		}
	case "numbered_list_item", "ordered_list_item", "ol":
		if text != "" {
			b.WriteString("1. " + text + "\n")
		}
	case "code", "code_block":
		text = strings.TrimRight(text, "\n")
		if strings.TrimSpace(text) != "" {
			b.WriteString("```" + strings.TrimSpace(strings.ToLower(block.Language)) + "\n" + text + "\n```\n\n")
		}
	case "quote", "blockquote", "callout":
		if text != "" {
			b.WriteString(quoteLines(text) + "\n")
		}
	case "divider", "hr", "line":
		b.WriteString("\n---\n\n")
	case "image", "media", "picture":
		source := safeLink(firstNonEmpty(block.URL, block.Src, block.Href))
		if source == "" {
			break
		}
		alt := firstNonEmpty(block.Alt, block.Name, block.Filename, "image")
		b.WriteString("![" + strings.TrimSpace(alt) + "](" + source + ")\n\n")
	case "file", "attachment", "card", "bookmark":
		source := safeLink(firstNonEmpty(block.URL, block.Href, block.Src))
		label := firstNonEmpty(block.Filename, block.Name, block.Alt, source)
		if source == "" {
			if text != "" {
				b.WriteString(text + "\n\n")
			}
			break
		}
		b.WriteString("[" + strings.TrimSpace(label) + "](" + source + ")\n\n")
	case "table":
		writeOnesTable(b, block)
	case "text", "paragraph", "":
		if text != "" {
			b.WriteString(text + "\n\n")
		}
	default:
		if text != "" {
			b.WriteString(text + "\n\n")
		}
	}
	if len(block.Children) > 0 {
		writeOnesBlocks(b, block.Children)
	}
}

func writeOnesTable(b *strings.Builder, block onesBlock) {
	rows := block.Rows
	if len(rows) == 0 {
		return
	}
	width := 0
	for _, row := range rows {
		if len(row) > width {
			width = len(row)
		}
	}
	if width == 0 {
		return
	}
	for index, row := range rows {
		cells := make([]string, width)
		for i := range cells {
			if i < len(row) {
				cells[i] = strings.ReplaceAll(strings.TrimSpace(row[i].value), "|", "\\|")
			}
		}
		b.WriteString("| " + strings.Join(cells, " | ") + " |\n")
		if index == 0 {
			b.WriteString("|" + strings.Repeat(" --- |", width) + "\n")
		}
	}
	b.WriteString("\n")
}

// onesBlockText is the text of one block: its runs first, then the other
// fields a block kind may put the same text in.
func onesBlockText(block onesBlock) string {
	if text := block.Text.String(); text != "" {
		return text
	}
	if text := block.Contents.String(); text != "" {
		return text
	}
	return block.Content.String()
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}
