package kbsync

import (
	"strings"

	"golang.org/x/net/html"
)

// StoredAttachment is one attachment listed on a Confluence page: the storage
// body refers to it by filename, the download endpoint by content id.
type StoredAttachment struct {
	ID          string
	Filename    string
	ContentType string
}

// StorageToMarkdown converts a Confluence storage-format body into Markdown.
// Attachment images and links become kbsync-asset:attachment:<id> so the
// engine can store a local copy; an unknown filename keeps its alt text.
func StorageToMarkdown(storage string, attachments []StoredAttachment) string {
	byFilename := make(map[string]StoredAttachment, len(attachments))
	for _, attachment := range attachments {
		byFilename[attachment.Filename] = attachment
	}
	root, err := html.Parse(strings.NewReader("<!DOCTYPE html><html><body>" + storage + "</body></html>"))
	if err != nil {
		return normalizeMarkdown(storage)
	}
	w := &storageWriter{attachments: byFilename}
	var b strings.Builder
	w.writeBlocks(&b, root)
	return normalizeMarkdown(b.String())
}

type storageWriter struct {
	attachments map[string]StoredAttachment
}

func (w *storageWriter) writeBlocks(b *strings.Builder, n *html.Node) {
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		w.writeBlock(b, child)
	}
}

func (w *storageWriter) writeBlock(b *strings.Builder, n *html.Node) {
	if n.Type == html.TextNode {
		if text := strings.TrimSpace(n.Data); text != "" {
			b.WriteString(escapeText(collapseSpace(text)))
			b.WriteString("\n\n")
		}
		return
	}
	if n.Type != html.ElementNode {
		return
	}
	tag := strings.ToLower(n.Data)
	switch tag {
	case "script", "style", "ac:parameter", "ac:placeholder", "ri:page", "ri:attachment", "ri:url", "ri:user":
		return
	case "p":
		if text := strings.TrimSpace(w.inlineOf(n)); text != "" {
			b.WriteString(text)
			b.WriteString("\n\n")
		}
	case "h1", "h2", "h3", "h4", "h5", "h6":
		level := int(tag[1] - '0')
		if text := strings.TrimSpace(w.inlineOf(n)); text != "" {
			b.WriteString(strings.Repeat("#", level) + " " + text + "\n\n")
		}
	case "ul", "ol":
		w.writeList(b, n, 0)
		b.WriteString("\n")
	case "pre":
		b.WriteString(w.codeBlock(n, ""))
	case "blockquote":
		var inner strings.Builder
		w.writeBlocks(&inner, n)
		b.WriteString(quoteLines(strings.TrimSpace(inner.String())))
		b.WriteString("\n\n")
	case "hr":
		b.WriteString("---\n\n")
	case "table":
		w.writeTable(b, n)
	case "ac:image":
		if image := w.image(n); image != "" {
			b.WriteString(image + "\n\n")
		}
	case "ac:link":
		if link := w.link(n); link != "" {
			b.WriteString(link + "\n\n")
		}
	case "ac:structured-macro":
		w.writeMacro(b, n)
	case "ac:task-list":
		w.writeTasks(b, n)
	case "ac:task":
		w.writeTask(b, n)
	case "div", "section", "article", "header", "footer", "main", "body", "html", "html:body":
		w.writeBlocks(b, n)
	case "strong", "b", "em", "i", "code", "a", "span", "font", "sub", "sup", "del", "s", "u":
		// Inline markup that ended up at the top level still reads as a
		// paragraph.
		if text := strings.TrimSpace(w.inlineOf(n)); text != "" {
			b.WriteString(text + "\n\n")
		}
	default:
		w.writeBlocks(b, n)
	}
}

func (w *storageWriter) inlineOf(n *html.Node) string {
	var b strings.Builder
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		b.WriteString(w.inline(child))
	}
	return b.String()
}

func (w *storageWriter) inline(n *html.Node) string {
	if n.Type == html.TextNode {
		return escapeText(collapseSpace(n.Data))
	}
	if n.Type != html.ElementNode {
		return ""
	}
	tag := strings.ToLower(n.Data)
	switch tag {
	case "strong", "b":
		return wrapInline(w.inlineOf(n), "**")
	case "em", "i":
		return wrapInline(w.inlineOf(n), "*")
	case "del", "s", "strike":
		return wrapInline(w.inlineOf(n), "~~")
	case "code":
		text := strings.TrimSpace(textContent(n))
		if text == "" {
			return ""
		}
		return "`" + strings.ReplaceAll(text, "`", "'") + "`"
	case "br":
		return "  \n"
	case "a":
		href := safeLink(attrOf(n, "href"))
		label := strings.TrimSpace(w.inlineOf(n))
		if href == "" {
			return label
		}
		if label == "" {
			label = href
		}
		return "[" + label + "](" + href + ")"
	case "img":
		src := safeLink(attrOf(n, "src"))
		if src == "" {
			return ""
		}
		return "![" + strings.TrimSpace(attrOf(n, "alt")) + "](" + src + ")"
	case "ac:image":
		return w.image(n)
	case "ac:link":
		return w.link(n)
	case "ac:placeholder", "ac:parameter", "ri:user", "script", "style":
		return ""
	case "ac:emoticon":
		name := attrOf(n, "ac:name")
		if name == "" {
			name = attrOf(n, "ac:emoji-fallback")
		}
		return ":" + name + ":"
	case "ac:inline-comment-marker":
		return w.inlineOf(n)
	case "sub":
		return "<sub>" + w.inlineOf(n) + "</sub>"
	case "sup":
		return "<sup>" + w.inlineOf(n) + "</sup>"
	case "p", "div", "section":
		return strings.TrimSpace(w.inlineOf(n)) + " "
	default:
		return w.inlineOf(n)
	}
}

// image renders ac:image: a stored attachment becomes an asset placeholder and
// an external ri:url stays a plain link.
func (w *storageWriter) image(n *html.Node) string {
	alt := strings.TrimSpace(attrOf(n, "ac:alt"))
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if child.Type != html.ElementNode {
			continue
		}
		switch strings.ToLower(child.Data) {
		case "ri:attachment":
			filename := attrOf(child, "ri:filename")
			attachment, ok := w.attachments[filename]
			if !ok {
				if alt == "" {
					alt = filename
				}
				return alt
			}
			label := alt
			if label == "" {
				label = filename
			}
			return "![" + label + "](" + assetPlaceholder("attachment:"+attachment.ID) + ")"
		case "ri:url":
			src := safeLink(attrOf(child, "ri:value"))
			if src == "" {
				return alt
			}
			if alt == "" {
				alt = "image"
			}
			return "![" + alt + "](" + src + ")"
		}
	}
	return alt
}

// link renders ac:link: an attachment link becomes an asset placeholder, a
// page link keeps its label (the remote page URL is not part of the body).
func (w *storageWriter) link(n *html.Node) string {
	label := ""
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if child.Type != html.ElementNode {
			continue
		}
		switch strings.ToLower(child.Data) {
		case "ac:link-body", "ac:plain-text-link-body":
			label = strings.TrimSpace(textContent(child))
		}
	}
	if label == "" {
		label = strings.TrimSpace(textContent(n))
	}
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if child.Type != html.ElementNode {
			continue
		}
		switch strings.ToLower(child.Data) {
		case "ri:attachment":
			filename := attrOf(child, "ri:filename")
			attachment, ok := w.attachments[filename]
			if !ok {
				if label == "" {
					label = filename
				}
				return label
			}
			if label == "" {
				label = filename
			}
			return "[" + label + "](" + assetPlaceholder("attachment:"+attachment.ID) + ")"
		case "ri:page":
			if label == "" {
				label = attrOf(child, "ri:content-title")
			}
		}
	}
	return label
}

func (w *storageWriter) writeMacro(b *strings.Builder, n *html.Node) {
	name := strings.ToLower(attrOf(n, "ac:name"))
	switch name {
	case "code", "noformat", "code-block":
		language := ""
		for _, parameter := range params(n) {
			if strings.EqualFold(parameter.name, "language") {
				language = parameter.value
			}
		}
		b.WriteString(w.codeBlock(n, language))
	case "info", "note", "tip", "warning", "panel", "expand":
		body := w.macroBody(n)
		if body == "" {
			return
		}
		b.WriteString(quoteLines(body))
		b.WriteString("\n\n")
	case "toc", "anchor", "children", "excerpt-include", "include", "recently-updated":
		return
	default:
		body := w.macroBody(n)
		if body != "" {
			b.WriteString(body)
			b.WriteString("\n\n")
		}
	}
}

// macroBody renders the rich-text body of a macro, falling back to every
// child so an unfamiliar macro keeps its text.
func (w *storageWriter) macroBody(n *html.Node) string {
	var b strings.Builder
	found := false
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if child.Type == html.ElementNode && strings.EqualFold(child.Data, "ac:rich-text-body") {
			found = true
			w.writeBlocks(&b, child)
		}
	}
	if !found {
		w.writeBlocks(&b, n)
	}
	return strings.TrimSpace(b.String())
}

// codeBlock renders a fenced code block from ac:plain-text-body or, for a
// plain <pre>, its text content.
func (w *storageWriter) codeBlock(n *html.Node, language string) string {
	text := ""
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if child.Type == html.ElementNode && strings.EqualFold(child.Data, "ac:plain-text-body") {
			text = textContent(child)
			break
		}
	}
	if text == "" {
		text = textContent(n)
	}
	text = strings.TrimRight(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	if strings.TrimSpace(text) == "" {
		return ""
	}
	fence := "```"
	for strings.Contains(text, fence) {
		fence += "`"
	}
	language = strings.TrimSpace(strings.TrimPrefix(strings.ToLower(language), "language-"))
	return fence + language + "\n" + text + "\n" + fence + "\n\n"
}

func (w *storageWriter) writeList(b *strings.Builder, n *html.Node, depth int) {
	ordered := strings.EqualFold(n.Data, "ol")
	index := 1
	for item := n.FirstChild; item != nil; item = item.NextSibling {
		if item.Type != html.ElementNode || !strings.EqualFold(item.Data, "li") {
			continue
		}
		marker := "- "
		if ordered {
			marker = itoa(index) + ". "
			index++
		}
		indent := strings.Repeat("  ", depth)
		var inline strings.Builder
		var nested []*html.Node
		for child := item.FirstChild; child != nil; child = child.NextSibling {
			if child.Type == html.ElementNode && (strings.EqualFold(child.Data, "ul") || strings.EqualFold(child.Data, "ol")) {
				nested = append(nested, child)
				continue
			}
			inline.WriteString(w.inline(child))
		}
		b.WriteString(indent + marker + strings.TrimSpace(inline.String()) + "\n")
		for _, child := range nested {
			w.writeList(b, child, depth+1)
		}
	}
}

func (w *storageWriter) writeTable(b *strings.Builder, n *html.Node) {
	rows := tableRows(n)
	if len(rows) == 0 {
		return
	}
	header := rows[0]
	b.WriteString("| " + strings.Join(header, " | ") + " |\n")
	b.WriteString("|" + strings.Repeat(" --- |", len(header)) + "\n")
	for _, row := range rows[1:] {
		for len(row) < len(header) {
			row = append(row, "")
		}
		b.WriteString("| " + strings.Join(row[:len(header)], " | ") + " |\n")
	}
	b.WriteString("\n")
}

func (w *storageWriter) writeTasks(b *strings.Builder, n *html.Node) {
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if child.Type == html.ElementNode && strings.EqualFold(child.Data, "ac:task") {
			w.writeTask(b, child)
		}
	}
	b.WriteString("\n")
}

func (w *storageWriter) writeTask(b *strings.Builder, n *html.Node) {
	status := ""
	text := ""
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if child.Type != html.ElementNode {
			continue
		}
		switch strings.ToLower(child.Data) {
		case "ac:task-status":
			status = strings.TrimSpace(textContent(child))
		case "ac:task-body":
			text = strings.TrimSpace(w.inlineOf(child))
		}
	}
	box := "[ ]"
	if status == "complete" {
		box = "[x]"
	}
	if text == "" {
		text = "待办"
	}
	b.WriteString("- " + box + " " + text + "\n")
}

func tableRows(n *html.Node) [][]string {
	var rows [][]string
	var walk func(node *html.Node)
	walk = func(node *html.Node) {
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			if child.Type != html.ElementNode {
				continue
			}
			switch strings.ToLower(child.Data) {
			case "tr":
				rows = append(rows, tableCells(child))
			case "thead", "tbody", "tfoot":
				walk(child)
			}
		}
	}
	walk(n)
	return rows
}

func tableCells(row *html.Node) []string {
	var cells []string
	for cell := row.FirstChild; cell != nil; cell = cell.NextSibling {
		if cell.Type != html.ElementNode {
			continue
		}
		tag := strings.ToLower(cell.Data)
		if tag != "td" && tag != "th" {
			continue
		}
		w := storageWriter{}
		text := strings.TrimSpace(w.inlineOf(cell))
		text = strings.ReplaceAll(text, "\n", " ")
		text = strings.ReplaceAll(text, "|", "\\|")
		cells = append(cells, text)
	}
	return cells
}

type macroParameter struct{ name, value string }

func params(n *html.Node) []macroParameter {
	var out []macroParameter
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if child.Type == html.ElementNode && strings.EqualFold(child.Data, "ac:parameter") {
			out = append(out, macroParameter{name: attrOf(child, "ac:name"), value: strings.TrimSpace(textContent(child))})
		}
	}
	return out
}

func attrOf(n *html.Node, key string) string {
	for _, attr := range n.Attr {
		if strings.EqualFold(attr.Key, key) {
			return attr.Val
		}
	}
	return ""
}

func textContent(n *html.Node) string {
	var b strings.Builder
	var walk func(node *html.Node)
	walk = func(node *html.Node) {
		if node.Type == html.TextNode {
			b.WriteString(node.Data)
		}
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			walk(child)
		}
	}
	walk(n)
	return b.String()
}

func wrapInline(text, mark string) string {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return text
	}
	return mark + trimmed + mark
}

func quoteLines(text string) string {
	lines := strings.Split(text, "\n")
	var b strings.Builder
	for _, line := range lines {
		if strings.TrimSpace(line) == "" {
			b.WriteString(">\n")
			continue
		}
		b.WriteString("> " + line + "\n")
	}
	return b.String()
}

func collapseSpace(text string) string {
	fields := strings.Fields(text)
	if len(fields) == 0 {
		return ""
	}
	// Keep one space where the source had whitespace, without collapsing
	// everything into a single line for preformatted contexts (those bypass
	// this helper).
	return strings.Join(fields, " ")
}

func escapeText(text string) string {
	replacer := strings.NewReplacer("\\", "\\\\", "*", "\\*", "_", "\\_", "[", "\\[", "]", "\\]", "<", "&lt;", ">", "&gt;")
	return replacer.Replace(text)
}

func normalizeMarkdown(text string) string {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	var out []string
	blank := 0
	for _, line := range lines {
		line = strings.TrimRight(line, " \t")
		if strings.TrimSpace(line) == "" {
			blank++
			if blank > 1 {
				continue
			}
		} else {
			blank = 0
		}
		out = append(out, line)
	}
	return strings.TrimSpace(strings.Join(out, "\n")) + "\n"
}

func itoa(value int) string {
	if value == 0 {
		return "0"
	}
	var digits []byte
	for value > 0 {
		digits = append([]byte{byte('0' + value%10)}, digits...)
		value /= 10
	}
	return string(digits)
}
