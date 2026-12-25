package handler

import (
	"net/http"

	"golang.org/x/text/language"
)

// openConnectorCopy is every sentence the credential form can show. The page
// is served by the API without the web app's translations, so its two
// languages live here.
type openConnectorCopy struct {
	Lang               string
	Title              func(app string) string
	Submit             string
	AccountLabel       string
	TeamAccountLabel   string
	WorkspaceLabel     string
	AccountNotice      string
	TeamNotice         string
	Required           func(field string) string
	Rejected           string
	ConnectFailedTitle string
	BadSubmission      string
	ExpiredTitle       string
	ExpiredBody        string
	UnavailableTitle   string
	UnavailableBody    string
	OAuthTitle         string
	OAuthBody          string
	SavedTitle         string
	SavedBody          string
	Continue           string
}

var openConnectorEnglish = openConnectorCopy{
	Lang:               "en",
	Title:              func(app string) string { return "Connect " + app },
	Submit:             "Connect",
	AccountLabel:       "Multica account",
	TeamAccountLabel:   "Team account, started by",
	WorkspaceLabel:     "Workspace",
	AccountNotice:      "What you enter is saved for this account, and agents use it in the runs this account starts. If this is not your account, close this page.",
	TeamNotice:         "What you enter is saved for the whole workspace, and any of its agents given the team account will use it. If you do not manage this workspace, close this page.",
	Required:           func(field string) string { return field + " is required." },
	Rejected:           "The app did not accept these details. Check them and try again.",
	ConnectFailedTitle: "Could not connect",
	BadSubmission:      "The form could not be read. Start the connection again from Multica.",
	ExpiredTitle:       "This link has expired or is not valid",
	ExpiredBody:        "Close this page and start the connection again from Multica.",
	UnavailableTitle:   "Could not load app settings",
	UnavailableBody:    "The connector service is unavailable. Try again later.",
	OAuthTitle:         "This app needs OAuth",
	OAuthBody:          "This app connects through an OAuth client set up in the OpenConnector console. Ask an admin.",
	SavedTitle:         "Details saved",
	SavedBody:          "Returning to Multica to finish the connection.",
	Continue:           "Continue to Multica",
}

var openConnectorChinese = openConnectorCopy{
	Lang:               "zh-CN",
	Title:              func(app string) string { return "连接 " + app },
	Submit:             "连接",
	AccountLabel:       "Multica 账号",
	TeamAccountLabel:   "团队账号，发起人",
	WorkspaceLabel:     "工作区",
	AccountNotice:      "你填写的信息会保存到这个账号，供该账号发起的智能体运行使用。如果这不是你的账号，请关闭页面。",
	TeamNotice:         "你填写的信息供整个工作区使用，分配了团队账号的智能体都会用到它。如果你不管理这个工作区，请关闭页面。",
	Required:           func(field string) string { return "请填写" + field + "。" },
	Rejected:           "应用没有接受这些信息，请核对后重试。",
	ConnectFailedTitle: "连接失败",
	BadSubmission:      "无法读取提交的内容，请回到 Multica 重新发起连接。",
	ExpiredTitle:       "链接已过期或无效",
	ExpiredBody:        "请关闭页面，回到 Multica 重新发起连接。",
	UnavailableTitle:   "无法读取应用设置",
	UnavailableBody:    "连接器服务暂时不可用，请稍后再试。",
	OAuthTitle:         "这个应用需要 OAuth",
	OAuthBody:          "这个应用通过 OpenConnector 控制台中配置的 OAuth 客户端连接，请联系管理员。",
	SavedTitle:         "信息已保存",
	SavedBody:          "正在返回 Multica 完成连接。",
	Continue:           "继续前往 Multica",
}

var openConnectorLanguages = language.NewMatcher([]language.Tag{language.English, language.Chinese})

// openConnectorCopyFor picks the language the browser prefers; English is the
// fallback for everything that is not Chinese.
func openConnectorCopyFor(r *http.Request) openConnectorCopy {
	if _, index := language.MatchStrings(openConnectorLanguages, r.Header.Get("Accept-Language")); index == 1 {
		return openConnectorChinese
	}
	return openConnectorEnglish
}
