package kbsync

import (
	"encoding/json"
	"strings"
)

// onesBlock is the part of an ONES collaboration block this converter reads.
// ONES stores a page as a flat block list whose text runs carry an "insert"
// string; richer blocks (images, files, tables) add their own fields.
type onesBlock struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Level    int    `json:"level"`
	Language string `json:"language"`
	Content  string `json:"content"`
	URL      string `json:"url"`
	Src      string `json:"src"`
	Href     string `json:"href"`
	Filename string `json:"filename"`
	Name     string `json:"name"`
	Alt      string `json:"alt"`
	Text     []struct {
		Insert string `json:"insert"`
	} `json:"text"`
	Children []onesBlock `json:"children"`
	Rows     [][]string  `json:"rows"`
}

// OnesBlocksToMarkdown converts an ONES page body (a JSON document carrying
// "blocks") into Markdown. Unknown block types keep their text so a new block
// kind never drops a page's content silently.
func OnesBlocksToMarkdown(content json.RawMessage) string {
	var document struct {
		Blocks []onesBlock `json:"blocks"`
	}
	if len(content) == 0 || json.Unmarshal(content, &document) != nil {
		return ""
	}
	var b strings.Builder
	writeOnesBlocks(&b, document.Blocks)
	return normalizeMarkdown(b.String())
}

func writeOnesBlocks(b *strings.Builder, blocks []onesBlock) {
	for _, block := range blocks {
		writeOnesBlock(b, block)
	}
}

func writeOnesBlock(b *strings.Builder, block onesBlock) {
	kind := strings.ToLower(strings.TrimSpace(block.Type))
	text := onesText(block)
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
		if text == "" {
			text = block.Content
		}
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
				cells[i] = strings.ReplaceAll(strings.TrimSpace(row[i]), "|", "\\|")
			}
		}
		b.WriteString("| " + strings.Join(cells, " | ") + " |\n")
		if index == 0 {
			b.WriteString("|" + strings.Repeat(" --- |", width) + "\n")
		}
	}
	b.WriteString("\n")
}

func onesText(block onesBlock) string {
	var parts []string
	for _, run := range block.Text {
		if run.Insert != "" {
			parts = append(parts, run.Insert)
		}
	}
	text := strings.TrimSpace(strings.Join(parts, ""))
	if text == "" {
		text = strings.TrimSpace(block.Content)
	}
	return text
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}
