package llm

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTranscribeAudioSendsMultipartAndReturnsText(t *testing.T) {
	var gotPath, gotModel, gotFile, gotFormat string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Fatalf("parse multipart: %v", err)
		}
		gotModel = r.FormValue("model")
		gotFormat = r.FormValue("response_format")
		file, header, err := r.FormFile("file")
		if err != nil {
			t.Fatalf("form file: %v", err)
		}
		defer file.Close()
		data, _ := io.ReadAll(file)
		gotFile = header.Filename + ":" + string(data)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"text":"张明：盘点每月一次"}`))
	}))
	defer srv.Close()

	retries, err := Retries(0)
	if err != nil {
		t.Fatal(err)
	}
	client := New(Config{APIKey: "test-key", BaseURL: srv.URL, MaxRetries: retries})
	text, err := client.TranscribeAudio(context.Background(), "", "访谈录音.m4a", []byte("audio-bytes"))
	if err != nil {
		t.Fatalf("TranscribeAudio: %v", err)
	}
	if text != "张明：盘点每月一次" {
		t.Fatalf("text = %q", text)
	}
	if gotPath != "/audio/transcriptions" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotModel != DefaultTranscriptionModel {
		t.Fatalf("model = %q", gotModel)
	}
	if gotFormat != "json" {
		t.Fatalf("response_format = %q", gotFormat)
	}
	if gotFile != "访谈录音.m4a:audio-bytes" {
		t.Fatalf("file = %q", gotFile)
	}
}

func TestTranscribeAudioMapsUnsupportedChannel(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":{"message":"audio transcription endpoint unsupported","type":"invalid_request_error"}}`))
	}))
	defer srv.Close()
	retries, _ := Retries(0)
	client := New(Config{APIKey: "test-key", BaseURL: srv.URL, MaxRetries: retries})
	_, err := client.TranscribeAudio(context.Background(), "whisper-1", "a.mp3", []byte("x"))
	if !errors.Is(err, ErrAudioTranscriptionUnsupported) {
		t.Fatalf("err = %v, want ErrAudioTranscriptionUnsupported", err)
	}
}

func TestTranscribeAudioRejectsEmptyAndUnconfigured(t *testing.T) {
	disabled := New(Config{})
	if _, err := disabled.TranscribeAudio(context.Background(), "", "a.mp3", []byte("x")); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("err = %v, want ErrNotConfigured", err)
	}
	retries, _ := Retries(0)
	client := New(Config{APIKey: "k", BaseURL: "http://127.0.0.1:1", MaxRetries: retries})
	if _, err := client.TranscribeAudio(context.Background(), "", "a.mp3", nil); err == nil || !strings.Contains(err.Error(), "empty") {
		t.Fatalf("err = %v, want empty input error", err)
	}
}
