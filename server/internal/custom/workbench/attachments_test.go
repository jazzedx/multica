package workbench

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	"github.com/multica-ai/multica/server/pkg/llm"
)

type fakeAttachmentLoader struct {
	files map[string]AttachmentData
	errs  map[string]error
	calls []string
}

func (l *fakeAttachmentLoader) LoadAttachment(_ context.Context, _ pgtype.UUID, attachmentID string) (AttachmentData, error) {
	l.calls = append(l.calls, attachmentID)
	if err := l.errs[attachmentID]; err != nil {
		return AttachmentData{}, err
	}
	if file, ok := l.files[attachmentID]; ok {
		return file, nil
	}
	return AttachmentData{}, errors.New("attachment not found")
}

// textOnlyModel hides fakeModel's GenerateJSONWithAttachments method so the
// endpoint can prove the explicit unsupported-attachment reason when a model
// channel has no file input capability.
type textOnlyModel struct {
	inner *fakeModel
}

func (m textOnlyModel) Enabled() bool { return m.inner.Enabled() }

func (m textOnlyModel) GenerateJSON(ctx context.Context, model, systemPrompt, userPrompt string, temperature float64, maxCompletionTokens int64) (string, error) {
	return m.inner.GenerateJSON(ctx, model, systemPrompt, userPrompt, temperature, maxCompletionTokens)
}

var _ Model = textOnlyModel{}

func attachmentOnlyMaterial(t *testing.T, store *projectFakeStore, attachmentName, attachmentURL string) {
	t.Helper()
	store.docs[0].Content = "- 素材类型：PDF\n- 来源：客户访谈\n- 采集时间：2026-12-01\n- 关联需求：无\n- 处理状态：待处理\n\n## 可检索文本\n\n## 附件\n\n- [" + attachmentName + "](" + attachmentURL + ")\n"
}

func readPDFFixture(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile("../knowledgebase/testdata/" + name)
	if err != nil {
		t.Fatalf("read fixture %s: %v", name, err)
	}
	return data
}

func TestExtractDraftsSendsAttachmentToModelWhenMaterialHasNoText(t *testing.T) {
	store := projectWorkbenchStore(t)
	attachmentID := "cccccccc-0000-0000-0000-000000000001"
	attachmentOnlyMaterial(t, store, "访谈.pdf", "/api/attachments/"+attachmentID+"/download")
	pdf := readPDFFixture(t, "scanned.pdf")
	loader := &fakeAttachmentLoader{files: map[string]AttachmentData{
		attachmentID: {Name: "访谈.pdf", ContentType: "application/pdf", Data: pdf},
	}}
	model := &fakeModel{
		enabled: true,
		raw:     `{"entries":[{"category":"business_rule","title":"退款时限","content":"签收后 7 天内可退款","source":"模型伪造"}]}`,
	}

	var out draftsAvailableReply
	callDrafts(t, Endpoint{Store: store, Model: model, Attachments: loader}, draftQuestion()).
		Want(http.StatusOK).JSON(&out)

	if !out.Available || len(out.Entries) != 1 {
		t.Fatalf("response = %+v, want one available attachment draft", out)
	}
	if out.Entries[0].Source != "MAT-001" {
		t.Fatalf("draft source = %q, want validated MAT-001", out.Entries[0].Source)
	}
	if model.attachmentCalls != 1 || len(model.attachments) != 1 {
		t.Fatalf("model attachment calls = %d, attachments = %d; want 1 and 1", model.attachmentCalls, len(model.attachments))
	}
	if model.attachments[0].ContentType != "application/pdf" || model.attachments[0].Name != "访谈.pdf" {
		t.Fatalf("attachment passed to model = %+v", model.attachments[0])
	}
	if string(model.attachments[0].Data) != string(pdf) {
		t.Fatal("attachment bytes changed before reaching the model")
	}
	if !strings.Contains(model.userPrompt, "MAT-001") || !strings.Contains(model.userPrompt, "访谈.pdf") {
		t.Fatalf("prompt lacks the material identity or attachment name:\n%s", model.userPrompt)
	}
	if !strings.Contains(model.userPrompt, "请直接解析随消息提供的该素材原始附件") {
		t.Fatalf("prompt does not tell the model to read the attachment:\n%s", model.userPrompt)
	}
	if len(loader.calls) != 1 || loader.calls[0] != attachmentID {
		t.Fatalf("loader calls = %v, want [%s]", loader.calls, attachmentID)
	}
}

func TestExtractDraftsLocallyExtractsPDFTextWithoutModelAttachmentSupport(t *testing.T) {
	store := projectWorkbenchStore(t)
	attachmentID := "cccccccc-0000-0000-0000-000000000007"
	attachmentOnlyMaterial(t, store, "访谈.pdf", "/api/attachments/"+attachmentID+"/download")
	loader := &fakeAttachmentLoader{files: map[string]AttachmentData{
		attachmentID: {Name: "访谈.pdf", ContentType: "application/pdf", Data: readPDFFixture(t, "interview.pdf")},
	}}
	inner := &fakeModel{
		enabled: true,
		raw:     `{"entries":[{"category":"business_rule","title":"退款时限","content":"签收后 7 天内可退款","source":"MAT-001"}]}`,
	}
	model := textOnlyModel{inner: inner}

	var out draftsAvailableReply
	callDrafts(t, Endpoint{Store: store, Model: model, Attachments: loader}, draftQuestion()).
		Want(http.StatusOK).JSON(&out)
	if !out.Available || len(out.Entries) != 1 {
		t.Fatalf("response = %+v, want one locally extracted PDF draft", out)
	}
	if out.Entries[0].Source != "MAT-001" {
		t.Fatalf("source = %q, want MAT-001", out.Entries[0].Source)
	}
	if inner.calls != 1 || inner.attachmentCalls != 0 {
		t.Fatalf("model calls = %d, attachment calls = %d; want text-only 1/0", inner.calls, inner.attachmentCalls)
	}
	for _, want := range []string{"调研访谈纪要", "签收后 7 天内可以退款", "第二页：发票规则待确认"} {
		if !strings.Contains(inner.userPrompt, want) {
			t.Fatalf("prompt missing extracted PDF text %q:\n%s", want, inner.userPrompt)
		}
	}
}

func TestExtractDraftsResolvesAttachmentFromStorageURL(t *testing.T) {
	store := projectWorkbenchStore(t)
	attachmentID := "cccccccc-0000-0000-0000-000000000002"
	attachmentOnlyMaterial(t, store, "扫描件.pdf", "https://files.example.test/workspaces/"+testWorkspaceID+"/"+attachmentID+".pdf")
	loader := &fakeAttachmentLoader{files: map[string]AttachmentData{
		attachmentID: {Name: "扫描件.pdf", ContentType: "application/pdf", Data: readPDFFixture(t, "scanned.pdf")},
	}}
	model := &fakeModel{enabled: true, raw: `{"entries":[]}`}

	callDrafts(t, Endpoint{Store: store, Model: model, Attachments: loader}, draftQuestion()).Want(http.StatusOK)
	if len(loader.calls) != 1 || loader.calls[0] != attachmentID {
		t.Fatalf("loader calls = %v, want attachment id parsed from storage URL", loader.calls)
	}
	if model.attachmentCalls != 1 {
		t.Fatalf("attachment model calls = %d, want 1", model.attachmentCalls)
	}
}

func TestExtractDraftsReportsUnsupportedModelForAttachmentOnlyMaterial(t *testing.T) {
	store := projectWorkbenchStore(t)
	attachmentOnlyMaterial(t, store, "访谈.pdf", "/api/attachments/cccccccc-0000-0000-0000-000000000003/download")
	inner := &fakeModel{enabled: true, raw: `{"entries":[]}`}
	model := textOnlyModel{inner: inner}

	var out unavailableReply
	callDrafts(t, Endpoint{Store: store, Model: model}, draftQuestion()).Want(http.StatusOK).JSON(&out)
	if out.Available || out.Reason != reasonAttachmentUnsupported {
		t.Fatalf("response = %+v, want %q", out, reasonAttachmentUnsupported)
	}
	if inner.calls != 0 {
		t.Fatalf("model calls = %d, want none without attachment capability", inner.calls)
	}
}

func TestExtractDraftsReportsModelRejectedAttachment(t *testing.T) {
	store := projectWorkbenchStore(t)
	attachmentID := "cccccccc-0000-0000-0000-000000000004"
	attachmentOnlyMaterial(t, store, "访谈.pdf", "/api/attachments/"+attachmentID+"/download")
	loader := &fakeAttachmentLoader{files: map[string]AttachmentData{
		attachmentID: {Name: "访谈.pdf", ContentType: "application/pdf", Data: readPDFFixture(t, "scanned.pdf")},
	}}
	model := &fakeModel{enabled: true, err: fmt.Errorf("%w: upstream 400", llm.ErrUnsupportedAttachment)}

	var out unavailableReply
	callDrafts(t, Endpoint{Store: store, Model: model, Attachments: loader}, draftQuestion()).Want(http.StatusOK).JSON(&out)
	if out.Available || out.Reason != reasonAttachmentUnsupported {
		t.Fatalf("response = %+v, want %q", out, reasonAttachmentUnsupported)
	}
}

func TestExtractDraftsReportsAttachmentFailureReasons(t *testing.T) {
	attachmentID := "cccccccc-0000-0000-0000-000000000005"
	cases := []struct {
		name   string
		loader *fakeAttachmentLoader
		data   []byte
		want   string
	}{
		{
			name:   "too large from loader",
			loader: &fakeAttachmentLoader{errs: map[string]error{attachmentID: ErrAttachmentTooLarge}},
			want:   reasonAttachmentTooLarge,
		},
		{
			name:   "unreadable attachment",
			loader: &fakeAttachmentLoader{errs: map[string]error{attachmentID: errors.New("storage down")}},
			want:   reasonAttachmentUnreadable,
		},
		{
			name: "unsupported file type",
			loader: &fakeAttachmentLoader{files: map[string]AttachmentData{
				attachmentID: {Name: "录音.m4a", ContentType: "audio/mp4", Data: []byte("audio")},
			}},
			want: reasonAttachmentUnsupported,
		},
		{
			name: "corrupt PDF",
			loader: &fakeAttachmentLoader{files: map[string]AttachmentData{
				attachmentID: {Name: "坏文件.pdf", ContentType: "application/pdf", Data: []byte("not a pdf")},
			}},
			want: reasonAttachmentUnreadable,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := projectWorkbenchStore(t)
			attachmentOnlyMaterial(t, store, "附件", "/api/attachments/"+attachmentID+"/download")
			model := &fakeModel{enabled: true, raw: `{"entries":[]}`}
			var out unavailableReply
			callDrafts(t, Endpoint{Store: store, Model: model, Attachments: tc.loader}, draftQuestion()).
				Want(http.StatusOK).JSON(&out)
			if out.Available || out.Reason != tc.want {
				t.Fatalf("response = %+v, want %q", out, tc.want)
			}
			if model.calls != 0 {
				t.Fatalf("model calls = %d, want none when the attachment cannot be prepared", model.calls)
			}
		})
	}
}

func TestExtractDraftsMergesTextAndAttachmentMaterialsAndValidatesSources(t *testing.T) {
	store := projectWorkbenchStore(t)
	addTestMaterial(t, store, "202", "MAT-002 扫描件访谈", " ")
	store.docs[len(store.docs)-1].Content = "- 素材类型：PDF\n- 来源：客户访谈\n- 采集时间：2026-12-02\n- 关联需求：无\n- 处理状态：待处理\n\n## 可检索文本\n\n## 附件\n\n- [扫描件.pdf](/api/attachments/cccccccc-0000-0000-0000-000000000006/download)\n"
	loader := &fakeAttachmentLoader{files: map[string]AttachmentData{
		"cccccccc-0000-0000-0000-000000000006": {Name: "扫描件.pdf", ContentType: "application/pdf", Data: readPDFFixture(t, "scanned.pdf")},
	}}
	model := &fakeModel{
		enabled: true,
		raw: `{"entries":[
			{"category":"business_rule","title":"退款时限","content":"7 天内可退款","source":"MAT-001"},
			{"category":"business_process","title":"扫描件流程","content":"扫描件提取的流程","source":"MAT-002"},
			{"category":"open_question","title":"发票","content":"发票待确认","source":"MAT-999"}
		]}`,
	}

	var out draftsAvailableReply
	callDrafts(t, Endpoint{Store: store, Model: model, Attachments: loader}, map[string]any{
		"projectId":   testProjectID,
		"materialIds": []string{"MAT-001", "MAT-002"},
	}).Want(http.StatusOK).JSON(&out)
	if !out.Available || len(out.Entries) != 3 {
		t.Fatalf("response = %+v, want 3 drafts", out)
	}
	if out.Entries[0].Source != "MAT-001" || out.Entries[1].Source != "MAT-002" || out.Entries[2].Source != "MAT-001" {
		t.Fatalf("sources = %+v, want [MAT-001 MAT-002 MAT-001]", []string{out.Entries[0].Source, out.Entries[1].Source, out.Entries[2].Source})
	}
	if model.attachmentCalls != 1 || len(model.attachments) != 1 {
		t.Fatalf("attachment calls = %d, attachments = %d; want 1 and 1", model.attachmentCalls, len(model.attachments))
	}
	for _, want := range []string{"MAT-001", "MAT-002", "扫描件.pdf"} {
		if !strings.Contains(model.userPrompt, want) {
			t.Fatalf("mixed prompt missing %q:\n%s", want, model.userPrompt)
		}
	}
}

func TestAttachmentIDFromURL(t *testing.T) {
	const id = "12345678-1234-1234-1234-123456789abc"
	for _, raw := range []string{
		"/api/attachments/" + id + "/download",
		"/api/attachments/" + id + "/download?exp=1",
		"https://app.example.test/api/attachments/" + id + "/content",
		"/workspaces/22222222-2222-2222-2222-222222222222/" + id + ".pdf",
		"https://cdn.example.test/workspaces/22222222-2222-2222-2222-222222222222/" + id + ".pdf",
		"/uploads/workspaces/22222222-2222-2222-2222-222222222222/" + id + ".pdf",
	} {
		if got := attachmentIDFromURL(raw); got != id {
			t.Fatalf("attachmentIDFromURL(%q) = %q, want %q", raw, got, id)
		}
	}
	if got := attachmentIDFromURL("/api/attachments/att-pdf/download"); got != "att-pdf" {
		t.Fatalf("short attachment id = %q, want att-pdf", got)
	}
	for _, raw := range []string{"", "https://files/访谈.pdf", "/api/attachments//download"} {
		if got := attachmentIDFromURL(raw); got != "" {
			t.Fatalf("attachmentIDFromURL(%q) = %q, want empty", raw, got)
		}
	}
}

func TestAttachmentURLRoundTripValidation(t *testing.T) {
	// Guard against a regression where the download-path regexp captures a
	// padded UUID that util.ParseUUID would reject later.
	got := attachmentIDFromURL("/api/attachments/12345678-1234-1234-1234-123456789abc/download")
	if _, err := util.ParseUUID(got); err != nil {
		t.Fatalf("parsed id %q is not a valid UUID: %v", got, err)
	}
}
