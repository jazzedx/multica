package knowledgebase

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"path"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/ledongthuc/pdf"
)

const (
	// MaxExtractedDocumentTextRunes bounds the text returned for one attachment
	// so a single large document cannot dominate the draft prompt budget.
	MaxExtractedDocumentTextRunes = 20000

	// maxDocumentXMLEntryBytes caps one decompressed XML part while reading an
	// Office package. Attachments are already bounded at upload time; this also
	// stops a crafted zip bomb from exhausting memory.
	maxDocumentXMLEntryBytes = 16 << 20

	// maxPDFPages bounds how many pages of a PDF are scanned for text. Larger
	// PDFs still get the first pages; the rune budget below bounds the result.
	maxPDFPages = 200
)

var (
	// ErrUnsupportedDocumentText means the file type has no automatic extractor.
	ErrUnsupportedDocumentText = errors.New("unsupported document type")
	// ErrUnreadableDocumentText means the file is not a readable Office package.
	ErrUnreadableDocumentText = errors.New("unreadable document")
)

var documentTextExtensions = map[string]bool{
	".docx": true,
	".xlsx": true,
	".pptx": true,
	".pdf":  true,
}

// SupportsDocumentText reports whether ExtractDocumentText handles filename.
// Office formats are read from XML parts inside a zip package; PDFs are read
// from their text layer.
func SupportsDocumentText(filename string) bool {
	return documentTextExtensions[documentExtension(filename)]
}

func documentExtension(filename string) string {
	normalized := strings.ReplaceAll(strings.TrimSpace(filename), `\`, "/")
	return strings.ToLower(path.Ext(normalized))
}

// ExtractDocumentText reads plain text from a .docx, .xlsx, .pptx or .pdf
// attachment. Paragraphs and rows are kept as separate lines; the result is
// trimmed and bounded by MaxExtractedDocumentTextRunes. A PDF without a text
// layer (for example a scan) returns an empty string without an error.
func ExtractDocumentText(filename string, data []byte) (string, error) {
	ext := documentExtension(filename)
	if !documentTextExtensions[ext] {
		return "", ErrUnsupportedDocumentText
	}
	if ext == ".pdf" {
		text, err := extractPDFText(data)
		if err != nil {
			return "", fmt.Errorf("%w: %v", ErrUnreadableDocumentText, err)
		}
		return normalizeDocumentText(text), nil
	}
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrUnreadableDocumentText, err)
	}

	var text string
	switch ext {
	case ".docx":
		text, err = extractDOCXText(zr)
	case ".xlsx":
		text, err = extractXLSXText(zr)
	case ".pptx":
		text, err = extractPPTXText(zr)
	}
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrUnreadableDocumentText, err)
	}
	return normalizeDocumentText(text), nil
}

// PDFPageCount reports the page count of a PDF. It is used to enforce the
// direct-to-model attachment page cap before sending a scanned PDF upstream.
func PDFPageCount(data []byte) (pages int, err error) {
	defer func() {
		if r := recover(); r != nil {
			pages, err = 0, fmt.Errorf("malformed PDF: %v", r)
		}
	}()
	reader, err := pdf.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return 0, err
	}
	return reader.NumPage(), nil
}

// extractPDFText reads the text layer from up to maxPDFPages pages. Encrypted
// or malformed PDFs are reported as errors; a PDF with no extractable text
// yields an empty string.
func extractPDFText(data []byte) (text string, err error) {
	defer func() {
		if r := recover(); r != nil {
			if text != "" {
				err = nil
				return
			}
			text, err = "", fmt.Errorf("malformed PDF: %v", r)
		}
	}()
	reader, err := pdf.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return "", err
	}
	pages := reader.NumPage()
	if pages <= 0 {
		return "", nil
	}
	if pages > maxPDFPages {
		pages = maxPDFPages
	}
	rawCap := MaxExtractedDocumentTextRunes * 2
	var b strings.Builder
	written := 0
	for i := 1; i <= pages; i++ {
		pageText, pageErr := reader.Page(i).GetPlainText(nil)
		if pageErr != nil {
			if written > 0 {
				break
			}
			return "", pageErr
		}
		pageText = strings.TrimSpace(pageText)
		if pageText == "" {
			continue
		}
		if written > 0 {
			b.WriteByte('\n')
			written++
		}
		runes := []rune(pageText)
		remaining := rawCap - written
		if remaining <= 0 {
			break
		}
		if len(runes) > remaining {
			b.WriteString(string(runes[:remaining]))
			written += remaining
			break
		}
		b.WriteString(pageText)
		written += len(runes)
		if written >= rawCap {
			break
		}
	}
	return b.String(), nil
}

func extractDOCXText(zr *zip.Reader) (string, error) {
	file := findZipFile(zr, "word/document.xml")
	if file == nil {
		return "", errors.New("missing word/document.xml")
	}
	data, err := readZipEntry(file)
	if err != nil {
		return "", err
	}
	return collectOfficeXMLText(data, officeXMLTextTags{
		text:      "t",
		paragraph: "p",
		breaks:    map[string]bool{"br": true, "cr": true},
	})
}

func extractPPTXText(zr *zip.Reader) (string, error) {
	var slides []*zip.File
	for _, file := range zr.File {
		if path.Dir(file.Name) != "ppt/slides" {
			continue
		}
		base := path.Base(file.Name)
		if strings.HasPrefix(base, "slide") && strings.HasSuffix(base, ".xml") {
			slides = append(slides, file)
		}
	}
	if len(slides) == 0 {
		return "", errors.New("missing ppt/slides")
	}
	sort.SliceStable(slides, func(i, j int) bool {
		return trailingNumber(slides[i].Name) < trailingNumber(slides[j].Name)
	})

	var b strings.Builder
	for _, slide := range slides {
		data, err := readZipEntry(slide)
		if err != nil {
			return "", err
		}
		text, err := collectOfficeXMLText(data, officeXMLTextTags{
			text:      "t",
			paragraph: "p",
			breaks:    map[string]bool{"br": true},
		})
		if err != nil {
			return "", err
		}
		if text != "" {
			b.WriteString(text)
			if !strings.HasSuffix(text, "\n") {
				b.WriteByte('\n')
			}
		}
	}
	return b.String(), nil
}

type officeXMLTextTags struct {
	text      string
	paragraph string
	breaks    map[string]bool
}

// collectOfficeXMLText writes character data inside <text> elements and ends a
// line at each </paragraph>, tolerating truncated XML as long as some text was
// already collected.
func collectOfficeXMLText(data []byte, tags officeXMLTextTags) (string, error) {
	var b strings.Builder
	dec := xml.NewDecoder(bytes.NewReader(data))
	depth := 0
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			if b.Len() > 0 {
				break
			}
			return "", err
		}
		switch t := tok.(type) {
		case xml.StartElement:
			local := t.Name.Local
			if local == tags.text {
				depth++
			} else if tags.breaks[local] {
				b.WriteByte('\n')
			}
		case xml.EndElement:
			local := t.Name.Local
			if local == tags.text && depth > 0 {
				depth--
			} else if local == tags.paragraph {
				b.WriteByte('\n')
			}
		case xml.CharData:
			if depth > 0 {
				b.Write(t)
			}
		}
	}
	return b.String(), nil
}

func extractXLSXText(zr *zip.Reader) (string, error) {
	sharedStrings, err := readXLSXSharedStrings(zr)
	if err != nil {
		return "", err
	}
	var sheets []*zip.File
	for _, file := range zr.File {
		if path.Dir(file.Name) != "xl/worksheets" {
			continue
		}
		base := path.Base(file.Name)
		if strings.HasPrefix(base, "sheet") && strings.HasSuffix(base, ".xml") {
			sheets = append(sheets, file)
		}
	}
	if len(sheets) == 0 {
		return "", errors.New("missing xl/worksheets")
	}
	sort.SliceStable(sheets, func(i, j int) bool {
		return trailingNumber(sheets[i].Name) < trailingNumber(sheets[j].Name)
	})

	var b strings.Builder
	for _, sheet := range sheets {
		data, err := readZipEntry(sheet)
		if err != nil {
			return "", err
		}
		text, err := collectXLSXSheetText(data, sharedStrings)
		if err != nil {
			if b.Len() > 0 {
				break
			}
			return "", err
		}
		b.WriteString(text)
	}
	return b.String(), nil
}

func readXLSXSharedStrings(zr *zip.Reader) ([]string, error) {
	file := findZipFile(zr, "xl/sharedStrings.xml")
	if file == nil {
		return nil, nil
	}
	data, err := readZipEntry(file)
	if err != nil {
		return nil, err
	}
	var sst struct {
		Items []struct {
			Text string `xml:"t"`
			Runs []struct {
				Text string `xml:"t"`
			} `xml:"r"`
		} `xml:"si"`
	}
	if err := xml.Unmarshal(data, &sst); err != nil {
		return nil, err
	}
	values := make([]string, 0, len(sst.Items))
	for _, item := range sst.Items {
		if len(item.Runs) > 0 {
			var b strings.Builder
			for _, run := range item.Runs {
				b.WriteString(run.Text)
			}
			values = append(values, b.String())
			continue
		}
		values = append(values, item.Text)
	}
	return values, nil
}

func collectXLSXSheetText(data []byte, sharedStrings []string) (string, error) {
	dec := xml.NewDecoder(bytes.NewReader(data))
	var rows []string
	var cells []string
	inCell := false
	cellType := ""
	var inlineText strings.Builder
	inInline := false
	inValue := false
	var valueText strings.Builder

	flushCell := func() {
		value := strings.TrimSpace(valueText.String())
		switch cellType {
		case "s":
			if index, err := strconv.Atoi(value); err == nil && index >= 0 && index < len(sharedStrings) {
				value = strings.TrimSpace(sharedStrings[index])
			} else {
				value = ""
			}
		case "inlineStr":
			value = strings.TrimSpace(inlineText.String())
		}
		cells = append(cells, value)
		cellType = ""
		inlineText.Reset()
		valueText.Reset()
	}
	flushRow := func() {
		for len(cells) > 0 && cells[len(cells)-1] == "" {
			cells = cells[:len(cells)-1]
		}
		if len(cells) > 0 {
			rows = append(rows, strings.Join(cells, "\t"))
		}
		cells = nil
	}

	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			if len(rows) > 0 || len(cells) > 0 {
				break
			}
			return "", err
		}
		switch t := tok.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case "row":
				cells = nil
			case "c":
				inCell = true
				cellType = ""
				for _, attr := range t.Attr {
					if attr.Name.Local == "t" {
						cellType = attr.Value
					}
				}
			case "v":
				if inCell {
					inValue = true
				}
			case "is":
				if inCell {
					inInline = true
				}
			}
		case xml.EndElement:
			switch t.Name.Local {
			case "c":
				if inCell {
					flushCell()
					inCell = false
				}
			case "row":
				flushRow()
			case "v":
				inValue = false
			case "is":
				inInline = false
			}
		case xml.CharData:
			if inValue {
				valueText.Write(t)
			} else if inInline {
				inlineText.Write(t)
			}
		}
	}
	if len(cells) > 0 {
		flushRow()
	}
	if len(rows) == 0 {
		return "", nil
	}
	return strings.Join(rows, "\n") + "\n", nil
}

func findZipFile(zr *zip.Reader, name string) *zip.File {
	for _, file := range zr.File {
		if file.Name == name {
			return file
		}
	}
	return nil
}

func readZipEntry(file *zip.File) ([]byte, error) {
	reader, err := file.Open()
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	data, err := io.ReadAll(io.LimitReader(reader, maxDocumentXMLEntryBytes))
	if err != nil {
		return nil, err
	}
	return data, nil
}

func trailingNumber(name string) int {
	base := strings.TrimSuffix(path.Base(name), path.Ext(name))
	end := len(base)
	start := end
	for start > 0 && base[start-1] >= '0' && base[start-1] <= '9' {
		start--
	}
	if start == end {
		return 0
	}
	number, err := strconv.Atoi(base[start:end])
	if err != nil {
		return 0
	}
	return number
}

func normalizeDocumentText(raw string) string {
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	raw = strings.ReplaceAll(raw, "\r", "\n")
	lines := strings.Split(raw, "\n")
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		out = append(out, line)
	}
	text := strings.Join(out, "\n")
	if utf8.RuneCountInString(text) > MaxExtractedDocumentTextRunes {
		text = string([]rune(text)[:MaxExtractedDocumentTextRunes])
	}
	return text
}
