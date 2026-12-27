package handler

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/llm"
)

type fakeAttachmentStorage struct {
	data   []byte
	getErr error
}

func (f *fakeAttachmentStorage) Upload(context.Context, string, []byte, string, string) (string, error) {
	return "", nil
}
func (f *fakeAttachmentStorage) Delete(context.Context, string)             {}
func (f *fakeAttachmentStorage) DeleteObject(context.Context, string) error { return nil }
func (f *fakeAttachmentStorage) DeleteKeys(context.Context, []string)       {}
func (f *fakeAttachmentStorage) KeyFromURL(raw string) string               { return raw }
func (f *fakeAttachmentStorage) ObjectURL(key string) string                { return key }
func (f *fakeAttachmentStorage) CdnDomain() string                          { return "" }
func (f *fakeAttachmentStorage) GetReader(context.Context, string) (io.ReadCloser, error) {
	if f.getErr != nil {
		return nil, f.getErr
	}
	return io.NopCloser(bytes.NewReader(f.data)), nil
}

type fakeMediaModel struct {
	enabled    bool
	imageReply string
	imageErr   error
	audioText  string
	audioErr   error
	waitCtx    bool
}

func (f *fakeMediaModel) Enabled() bool { return f.enabled }

func (f *fakeMediaModel) GenerateJSONWithAttachments(ctx context.Context, model, systemPrompt, userPrompt string, attachments []llm.FileAttachment, temperature float64, maxCompletionTokens int64) (string, error) {
	if f.waitCtx {
		<-ctx.Done()
		return "", ctx.Err()
	}
	return f.imageReply, f.imageErr
}

func (f *fakeMediaModel) TranscribeAudio(ctx context.Context, model, filename string, data []byte) (string, error) {
	if f.waitCtx {
		<-ctx.Done()
		return "", ctx.Err()
	}
	return f.audioText, f.audioErr
}

type attachmentTextReply struct {
	Text  string `json:"text"`
	Error string `json:"error"`
	Code  string `json:"code"`
}

func mediaAttachment(filename, contentType string, size int64) db.Attachment {
	return db.Attachment{
		Filename:    filename,
		ContentType: contentType,
		Url:         "https://files/" + filename,
		SizeBytes:   size,
	}
}

func callServeAttachmentText(t *testing.T, att db.Attachment, store *fakeAttachmentStorage, model any) (*httptest.ResponseRecorder, attachmentTextReply) {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/attachments/00000000-0000-0000-0000-000000000000/text", nil)
	serveAttachmentText(rec, req.Context(), att, store, model)
	var reply attachmentTextReply
	if err := json.Unmarshal(rec.Body.Bytes(), &reply); err != nil {
		t.Fatalf("decode body %q: %v", rec.Body.String(), err)
	}
	return rec, reply
}

func minimalDOCX(t *testing.T, text string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("word/document.xml")
	if err != nil {
		t.Fatal(err)
	}
	xmlBody := `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>` + text + `</w:t></w:r></w:p></w:body></w:document>`
	if _, err := w.Write([]byte(xmlBody)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestServeAttachmentTextMediaSuccess(t *testing.T) {
	model := &fakeMediaModel{
		enabled:    true,
		imageReply: `{"text":"拣货看板\n待拣 12 单"}`,
		audioText:  "张明：库存盘点每月一次。",
	}
	store := &fakeAttachmentStorage{data: []byte("media-bytes")}

	imageRec, imageReply := callServeAttachmentText(t, mediaAttachment("拣货看板截图.png", "image/png", int64(len(store.data))), store, model)
	if imageRec.Code != http.StatusOK || imageReply.Text != "拣货看板\n待拣 12 单" {
		t.Fatalf("image: status=%d reply=%+v body=%s", imageRec.Code, imageReply, imageRec.Body.String())
	}

	audioRec, audioReply := callServeAttachmentText(t, mediaAttachment("访谈录音-04.m4a", "audio/mp4", int64(len(store.data))), store, model)
	if audioRec.Code != http.StatusOK || audioReply.Text != "张明：库存盘点每月一次。" {
		t.Fatalf("audio: status=%d reply=%+v body=%s", audioRec.Code, audioReply, audioRec.Body.String())
	}

	emptyImage := &fakeMediaModel{enabled: true, imageReply: `{"text":"  "}`}
	emptyImageRec, emptyImageReply := callServeAttachmentText(t, mediaAttachment("空白截图.png", "image/png", 1), store, emptyImage)
	if emptyImageRec.Code != http.StatusOK || emptyImageReply.Text != "" {
		t.Fatalf("empty image: status=%d reply=%+v", emptyImageRec.Code, emptyImageReply)
	}
	emptyAudio := &fakeMediaModel{enabled: true, audioText: "   "}
	emptyAudioRec, emptyAudioReply := callServeAttachmentText(t, mediaAttachment("静音.mp3", "audio/mpeg", 1), store, emptyAudio)
	if emptyAudioRec.Code != http.StatusOK || emptyAudioReply.Text != "" {
		t.Fatalf("empty audio: status=%d reply=%+v", emptyAudioRec.Code, emptyAudioReply)
	}
}

func TestServeAttachmentTextErrorContracts(t *testing.T) {
	store := &fakeAttachmentStorage{data: []byte("media-bytes")}
	model := &fakeMediaModel{enabled: true, imageReply: `{"text":"x"}`, audioText: "x"}

	t.Run("unsupported type 415", func(t *testing.T) {
		rec, reply := callServeAttachmentText(t, mediaAttachment("旧文档.doc", "application/msword", 10), store, model)
		if rec.Code != http.StatusUnsupportedMediaType || reply.Code != "unsupported_media_type" {
			t.Fatalf("status=%d reply=%+v", rec.Code, reply)
		}
	})

	t.Run("image over limit 413", func(t *testing.T) {
		rec, reply := callServeAttachmentText(t, mediaAttachment("大图.png", "image/png", 10<<20+1), store, model)
		if rec.Code != http.StatusRequestEntityTooLarge || reply.Code != "payload_too_large" {
			t.Fatalf("status=%d reply=%+v", rec.Code, reply)
		}
	})

	t.Run("audio over limit 413", func(t *testing.T) {
		rec, reply := callServeAttachmentText(t, mediaAttachment("长录音.m4a", "audio/mp4", 25<<20+1), store, model)
		if rec.Code != http.StatusRequestEntityTooLarge || reply.Code != "payload_too_large" {
			t.Fatalf("status=%d reply=%+v", rec.Code, reply)
		}
	})

	t.Run("model unavailable 503", func(t *testing.T) {
		rec, reply := callServeAttachmentText(t, mediaAttachment("截图.png", "image/png", 5), store, nil)
		if rec.Code != http.StatusServiceUnavailable || reply.Code != "ocr_unavailable" {
			t.Fatalf("image status=%d reply=%+v", rec.Code, reply)
		}
		rec, reply = callServeAttachmentText(t, mediaAttachment("录音.mp3", "audio/mpeg", 5), store, nil)
		if rec.Code != http.StatusServiceUnavailable || reply.Code != "transcription_unavailable" {
			t.Fatalf("audio status=%d reply=%+v", rec.Code, reply)
		}
		disabled := &fakeMediaModel{enabled: false}
		rec, reply = callServeAttachmentText(t, mediaAttachment("截图.png", "image/png", 5), store, disabled)
		if rec.Code != http.StatusServiceUnavailable || reply.Code != "ocr_unavailable" {
			t.Fatalf("disabled status=%d reply=%+v", rec.Code, reply)
		}
	})

	t.Run("unreadable media 422", func(t *testing.T) {
		badImage := &fakeMediaModel{enabled: true, imageReply: "not json"}
		rec, reply := callServeAttachmentText(t, mediaAttachment("截图.png", "image/png", 5), store, badImage)
		if rec.Code != http.StatusUnprocessableEntity || reply.Code != "media_unreadable" {
			t.Fatalf("image status=%d reply=%+v", rec.Code, reply)
		}
		badDoc := &fakeAttachmentStorage{data: []byte("not a zip")}
		rec, reply = callServeAttachmentText(t, mediaAttachment("损坏.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 9), badDoc, model)
		if rec.Code != http.StatusUnprocessableEntity || reply.Code != "media_unreadable" {
			t.Fatalf("doc status=%d reply=%+v", rec.Code, reply)
		}
	})

	t.Run("upstream failure 502", func(t *testing.T) {
		failing := &fakeMediaModel{enabled: true, imageErr: errors.New("upstream boom")}
		rec, reply := callServeAttachmentText(t, mediaAttachment("截图.png", "image/png", 5), store, failing)
		if rec.Code != http.StatusBadGateway || reply.Code != "media_upstream_failed" {
			t.Fatalf("status=%d reply=%+v", rec.Code, reply)
		}
	})

	t.Run("extraction timeout 504", func(t *testing.T) {
		oldImage, oldAudio := mediaImageExtractionTimeout, mediaAudioExtractionTimeout
		mediaImageExtractionTimeout = 15 * time.Millisecond
		mediaAudioExtractionTimeout = 15 * time.Millisecond
		t.Cleanup(func() {
			mediaImageExtractionTimeout = oldImage
			mediaAudioExtractionTimeout = oldAudio
		})
		slow := &fakeMediaModel{enabled: true, waitCtx: true}
		rec, reply := callServeAttachmentText(t, mediaAttachment("截图.png", "image/png", 5), store, slow)
		if rec.Code != http.StatusGatewayTimeout || reply.Code != "media_extraction_timeout" {
			t.Fatalf("image status=%d reply=%+v", rec.Code, reply)
		}
		rec, reply = callServeAttachmentText(t, mediaAttachment("录音.mp3", "audio/mpeg", 5), store, slow)
		if rec.Code != http.StatusGatewayTimeout || reply.Code != "media_extraction_timeout" {
			t.Fatalf("audio status=%d reply=%+v", rec.Code, reply)
		}
	})
}

func TestServeAttachmentTextDocumentPath(t *testing.T) {
	docx := minimalDOCX(t, "液压支架设计计算引擎梳理")
	store := &fakeAttachmentStorage{data: docx}
	rec, reply := callServeAttachmentText(t, mediaAttachment("设计文档.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", int64(len(docx))), store, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(reply.Text, "液压支架设计计算引擎梳理") {
		t.Fatalf("text = %q", reply.Text)
	}

	missing := &fakeAttachmentStorage{getErr: errors.New("gone")}
	rec, _ = callServeAttachmentText(t, mediaAttachment("设计文档.docx", "", 10), missing, nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing object status = %d", rec.Code)
	}
}
