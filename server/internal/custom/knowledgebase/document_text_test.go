package knowledgebase

import (
	"archive/zip"
	"bytes"
	"errors"
	"os"
	"strings"
	"testing"
)

func zipArchive(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	for name, content := range files {
		entry, err := writer.Create(name)
		if err != nil {
			t.Fatalf("create %s: %v", name, err)
		}
		if _, err := entry.Write([]byte(content)); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close zip: %v", err)
	}
	return buf.Bytes()
}

func TestSupportsDocumentText(t *testing.T) {
	for _, name := range []string{"访谈.docx", "规则.XLSX", "汇报.PPTX", "访谈.pdf", `C:\docs\a.pdf`} {
		if !SupportsDocumentText(name) {
			t.Fatalf("SupportsDocumentText(%q) = false, want true", name)
		}
	}
	for _, name := range []string{"notes.md", "录音.m4a", "无扩展名", ""} {
		if SupportsDocumentText(name) {
			t.Fatalf("SupportsDocumentText(%q) = true, want false", name)
		}
	}
}

func TestExtractPDFText(t *testing.T) {
	data, err := os.ReadFile("testdata/interview.pdf")
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	text, err := ExtractDocumentText("访谈.pdf", data)
	if err != nil {
		t.Fatalf("ExtractDocumentText() error = %v", err)
	}
	for _, want := range []string{"调研访谈纪要", "签收后 7 天内可以退款", "第二页：发票规则待确认"} {
		if !strings.Contains(text, want) {
			t.Fatalf("ExtractDocumentText() = %q, want to contain %q", text, want)
		}
	}
	if strings.Index(text, "调研访谈纪要") > strings.Index(text, "第二页") {
		t.Fatalf("PDF pages out of order: %q", text)
	}
	pages, err := PDFPageCount(data)
	if err != nil || pages != 2 {
		t.Fatalf("PDFPageCount() = %d, %v; want 2, nil", pages, err)
	}
}

func TestExtractPDFWithoutTextLayerReturnsEmpty(t *testing.T) {
	data, err := os.ReadFile("testdata/scanned.pdf")
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	text, err := ExtractDocumentText("扫描件.pdf", data)
	if err != nil {
		t.Fatalf("ExtractDocumentText() error = %v", err)
	}
	if strings.TrimSpace(text) != "" {
		t.Fatalf("ExtractDocumentText() = %q, want empty text", text)
	}
}

func TestExtractDOCXText(t *testing.T) {
	archive := zipArchive(t, map[string]string{
		"word/document.xml": `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>液压支架设计</w:t></w:r><w:r><w:t>计算引擎梳理</w:t></w:r></w:p>
    <w:p><w:r><w:t>第一段</w:t><w:br/><w:t>换行后</w:t></w:r></w:p>
    <w:p><w:r><w:delText>已删除内容</w:delText></w:r></w:p>
  </w:body>
</w:document>`,
	})
	text, err := ExtractDocumentText("访谈.docx", archive)
	if err != nil {
		t.Fatalf("ExtractDocumentText() error = %v", err)
	}
	want := "液压支架设计计算引擎梳理\n第一段\n换行后"
	if text != want {
		t.Fatalf("ExtractDocumentText() = %q, want %q", text, want)
	}
}

func TestExtractXLSXText(t *testing.T) {
	archive := zipArchive(t, map[string]string{
		"xl/sharedStrings.xml": `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>规则名称</t></si>
  <si><r><t>补货</t></r><r><t>周期</t></r></si>
</sst>`,
		"xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
    <row r="2"><c r="A2"><v>7</v></c><c r="B2" t="inlineStr"><is><t>天</t></is></c></row>
  </sheetData>
</worksheet>`,
	})
	text, err := ExtractDocumentText("规则表.xlsx", archive)
	if err != nil {
		t.Fatalf("ExtractDocumentText() error = %v", err)
	}
	want := "规则名称\t补货周期\n7\t天"
	if text != want {
		t.Fatalf("ExtractDocumentText() = %q, want %q", text, want)
	}
}

func TestExtractPPTXTextOrdersSlidesNumerically(t *testing.T) {
	archive := zipArchive(t, map[string]string{
		"ppt/slides/slide2.xml":  `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第二页</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
		"ppt/slides/slide10.xml": `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第十页</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
		"ppt/slides/slide1.xml":  `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第一页</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
	})
	text, err := ExtractDocumentText("汇报.pptx", archive)
	if err != nil {
		t.Fatalf("ExtractDocumentText() error = %v", err)
	}
	want := "第一页\n第二页\n第十页"
	if text != want {
		t.Fatalf("ExtractDocumentText() = %q, want %q", text, want)
	}
}

func TestExtractDocumentTextRejectsUnsupportedAndInvalidFiles(t *testing.T) {
	if _, err := ExtractDocumentText("录音.m4a", []byte("not a document")); !errors.Is(err, ErrUnsupportedDocumentText) {
		t.Fatalf("unsupported error = %v, want ErrUnsupportedDocumentText", err)
	}
	if _, err := ExtractDocumentText("访谈.pdf", []byte("not a pdf")); !errors.Is(err, ErrUnreadableDocumentText) {
		t.Fatalf("invalid pdf error = %v, want ErrUnreadableDocumentText", err)
	}
	if _, err := ExtractDocumentText("访谈.docx", []byte("not a zip")); !errors.Is(err, ErrUnreadableDocumentText) {
		t.Fatalf("invalid archive error = %v, want ErrUnreadableDocumentText", err)
	}
	if _, err := ExtractDocumentText("空的.docx", zipArchive(t, map[string]string{"other.xml": "<x/>"})); !errors.Is(err, ErrUnreadableDocumentText) {
		t.Fatalf("missing document.xml error = %v, want ErrUnreadableDocumentText", err)
	}
}

func TestExtractDocumentTextBoundsOutput(t *testing.T) {
	long := strings.Repeat("长", MaxExtractedDocumentTextRunes+50)
	archive := zipArchive(t, map[string]string{
		"word/document.xml": "<w:document><w:body><w:p><w:r><w:t>" + long + "</w:t></w:r></w:p></w:body></w:document>",
	})
	text, err := ExtractDocumentText("长文.docx", archive)
	if err != nil {
		t.Fatalf("ExtractDocumentText() error = %v", err)
	}
	if got := len([]rune(text)); got != MaxExtractedDocumentTextRunes {
		t.Fatalf("rune length = %d, want %d", got, MaxExtractedDocumentTextRunes)
	}
}
