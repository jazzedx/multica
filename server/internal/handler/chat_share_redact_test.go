package handler

import (
	"strings"
	"testing"
	"time"
)

func TestRedactShareTextKeepsTextAroundLinks(t *testing.T) {
	for in, want := range map[string]string{
		"访问https://a.com/x，再执行迁移，最后验证。":                                           "访问[URL]，再执行迁移，最后验证。",
		"详见 [部署文档](https://wiki.local/a/b)，然后重启服务并检查日志。":                          "详见 [部署文档]([URL])，然后重启服务并检查日志。",
		"（见 https://a.com/x）。":                                                    "（见 [URL]）。",
		"(see https://a.com/x) then restart":                                      "(see [URL]) then restart",
		"https://en.wiki.test/Go_(language) is":                                   "[URL] is",
		"[Go](https://en.wiki.test/Go_(language)) is":                             "[Go]([URL]) is",
		"[Go](https://a.com/x \"Title\") is":                                      "[Go]([URL] \"Title\") is",
		"[文档](<https://a.com/a b（1）.pdf>)，继续":                                     "[文档]([URL])，继续",
		"![图](/api/attachments/a/download)，继续":                                    "![图]([URL])，继续",
		"[https://a.com/x](https://a.com/x)，继续":                                   "[[URL]]([URL])，继续",
		"[a](https://a.com/x)，见[b](https://b.com/?q=1)。":                          "[a]([URL])，见[b]([URL])。",
		"访问https://a.com/x，然后用API调用":                                              "访问[URL]，然后用API调用",
		"[https://a.com/x](https://a.com/x) 继续":                                   "[[URL]]([URL]) 继续",
		"见https://a.com/x，再看[b](https://b.com/?q=1)。":                             "见[URL]，再看[b]([URL])。",
		"https://pan.test/s/x，提取码：abcd":                                           "[URL]，[REDACTED]",
		"https://pan.test/s/x 访问码: abcd":                                          "[URL] [REDACTED]",
		"[broken](https://a.com/x":                                                "[broken]([URL]",
		"修复见[PR 12](https://git.corp/pr/12)，关联[VTX-12](mention://issue/abc)，请评审。": "修复见[PR 12]([URL])，关联[VTX-12](mention://issue/abc)，请评审。",
		"[a](https://a.com/x)，见[b](docs/a.md)":                                    "[a]([URL])，见[b](docs/a.md)",
		"见https://a.com/x，再看[b](docs/a.md)。":                                      "见[URL]，再看[b](docs/a.md)。",
		"没有链接（只有文字）。":                                                             "没有链接（只有文字）。",
	} {
		if got := redactShareText(in); got != want {
			t.Errorf("%q\n got %q\nwant %q", in, got, want)
		}
	}
}

func TestRedactShareTextRemovesWholeSignedURL(t *testing.T) {
	for _, in := range []string{
		"https://host/部署.pdf?X-Amz-Signature=SECRET",
		"下载https://host/部署手册.pdf?X-Amz-Signature=SECRET，然后安装",
		"https://host/报告（终稿）.pdf?X-Amz-Signature=SECRET",
		"https://host/get?name=报告（终稿）.pdf&sig=SECRET，完",
		"https://host/a).pdf?sig=SECRET",
		"[报告](https://host/报告（终稿）.pdf?X-Amz-Signature=SECRET)，完",
		"[报告](https://host/报告(1)).pdf?sig=SECRET)，完",
		"[报告](<https://host/报告 1.pdf?sig=SECRET>)",
		"[报告](https://host/报告.pdf?sig=SECRET",
		"https://host/api/attachments/a/download?token=SECRET",
		"/api/files/部署.pdf?token=SECRET",
	} {
		if got := redactShareText(in); strings.Contains(got, "SECRET") || !strings.Contains(got, "[URL]") {
			t.Errorf("%q left %q", in, got)
		}
	}
}

// A terminator inside a URL must not end it while URL structure still follows.
func TestRedactShareTextRemovesSecretsBehindTerminators(t *testing.T) {
	jwt := "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N"
	for in, want := range map[string]string{
		// User info.
		"git clone https://oauth2:Ab)SECRET9@gitlab.corp/team/x.git done": "git clone [URL] done",
		"用 https://admin:p）SECRET@host/x 登录":                              "用 [URL] 登录",
		"[仓库](https://bot:a)SECRET@git.corp/x.git)":                       "[仓库]([URL])",
		"https://admin:p）SEC'RET@host/x":                                  "[URL]'RET@host/x",
		// Bare query, bare fragment, non-ASCII name, path segment.
		"https://host/报告（终稿）.pdf#SECRET":       "[URL]",
		"https://host/报告（终稿）.pdf?SECRET":       "[URL]",
		"https://host/报告（终稿）.pdf?签名=SECRET":    "[URL]",
		"https://host/报告（终稿）/s/SECRET":         "[URL]",
		"https://host/x？sig=SECRET":            "[URL]",
		"[报告](https://host/报告（终稿）/s/SECRET)，完": "[报告]([URL])，完",
		// The last value itself.
		"https://h/x?sig=ab)SECRET":         "[URL]",
		"https://h/x?password=Ab)SECRET 登录": "[URL] 登录",
		"[a](https://h/x?sig=a)SECRET)":     "[a]([URL])",
		// A named credential is masked up to white space, whatever ends the URL.
		"https://h/x?password=Ab，SECRET 登录":               "[URL] 登录",
		"https://h/login?user=bob&password=Ab)!SECRET ok": "[URL] ok",
		"https://h/x?password=pa'SECRET ok":               "[URL] ok",
		"https://h/x?access_token=Ab（SECRET ok":           "[URL] ok",
		"[登录](https://h/x?password=Ab)!SECRET) ok":        "[登录]([URL] ok",
		// Known tokens must not cut the URL short.
		"https://h/x?tok=" + jwt + "&sig=SECRET ok":                          "[URL] ok",
		"https://h/x?tok=ghp_" + strings.Repeat("a1", 18) + "&sig=SECRET ok": "[URL] ok",
	} {
		if got := redactShareText(in); got != want {
			t.Errorf("%q\n got %q\nwant %q", in, got, want)
		}
	}
}

// The cost of the rule, and the one form it cannot tell from ordinary text.
func TestRedactShareTextLinkBoundaryLimits(t *testing.T) {
	for in, want := range map[string]string{
		"https://a.com/x，见#123 继续":             "[URL] 继续",
		"先看https://a.com/x、https://b.com/y，再说": "先看[URL]，再说",
		"[a](https://a.com/x)，前端/后端 继续":        "[a]([URL] 继续",
		"https://h/x?sig=ab，cd":                "[URL]，cd",
		"https://h/x?sig=a)-cd":                "[URL])-cd",
		"https://admin:pa'ss@host/x":           "[URL]'ss@host/x",
	} {
		if got := redactShareText(in); got != want {
			t.Errorf("%q\n got %q\nwant %q", in, got, want)
		}
	}
}

func TestRedactShareTextStillMasksKnownSecrets(t *testing.T) {
	for in, want := range map[string]string{
		"连接 postgres://app:SECRET@db.corp:5432/x 即可":                                   "连接 [REDACTED CONNECTION STRING]@db.corp:5432/x 即可",
		"用 redis://u:SECRET@cache/0，见https://a.com/x":                                  "用 [REDACTED CONNECTION STRING]@cache/0，见[URL]",
		"key AKIAIOSFODNN7EXAMPLE ok":                                                  "key [REDACTED AWS KEY] ok",
		"DB_PASSWORD=SECRET\n然后看 https://a.com/x?k=AKIAIOSFODNN7EXAMPLE&sig=SECRET ok": "DB_[REDACTED]\n然后看 [URL] ok",
	} {
		if got := redactShareText(in); got != want {
			t.Errorf("%q\n got %q\nwant %q", in, got, want)
		}
	}
}

func TestRedactShareTextKeepsSensitiveRule(t *testing.T) {
	for _, in := range []string{
		"password=SECRET", "| password: | SECRET |", "| 密码： | SECRET | 说明 |", "口令：SECRET，稍后修改",
		"token: https://a.com/x，SECRET",
	} {
		if got := redactShareText(in); strings.Contains(got, "SECRET") {
			t.Errorf("%q left %q", in, got)
		}
	}
}

// Excerpts can hold 128 KiB and are redacted again on every read.
func TestRedactShareTextStaysFastOnLongRuns(t *testing.T) {
	start := time.Now()
	for _, unit := range []string{"https://a.b，", "](https://a", "，", "https://a?b=c，，", "(", "https://a，\"", "](https://a)，", "]("} {
		redactShareText("https://a.com/" + strings.Repeat(unit, 128*1024/len(unit)) + "?x=y")
	}
	if took := time.Since(start); took > 20*time.Second {
		t.Fatalf("took %s", took)
	}
}
