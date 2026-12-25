package quickcreate

import "testing"

func TestExtractQuickCreateAssigneeMentions(t *testing.T) {
	const (
		xID = "11111111-1111-4111-8111-111111111111"
		yID = "22222222-2222-4222-8222-222222222222"
	)
	x := "[@X](mention://agent/" + xID + ")"
	y := "[@Y](mention://member/" + yID + ")"

	cases := []struct {
		name    string
		prompt  string
		wantIDs []string
	}{
		{"zh explicit jiaogei + cc", "交给 " + x + " 处理，cc " + y + " 优化首页", []string{xID}},
		{"zh after markdown link on same line", "跟进 [PR #13152](https://github.com/multica-ai/multica/pull/13152)，交给 " + x + " 处理，cc " + y, []string{xID}},
		{"zh after leading bracket tag", "[Web] 交给 " + x + " 处理，cc " + y, []string{xID}},
		{"zh explicit fenpei", "优化首页，分配给 " + x, []string{xID}},
		{"zh explicit rang laizuo", "让 " + x + " 来做这个优化", []string{xID}},
		{"zh explicit you fuze", "这个问题由 " + x + " 负责跟进", []string{xID}},
		{"zh imperative with object containing de", "交给 " + x + " 处理登录页的按钮遮挡问题", []string{xID}},
		{"zh separate clause after retrospective", "复盘昨天的 P0 故障，交给 " + x + " 处理", []string{xID}},
		{"zh separate clause after negation", "不要改接口契约，交给 " + x + " 处理", []string{xID}},
		{"zh contrast pivot instead of", "不要给 " + y + " 而是交给 " + x + " 处理", []string{xID}},
		{"en assign this to + cc", "Fix login bug, assign this to " + x + ", cc " + y, []string{xID}},
		{"en have handle", "Please have " + x + " handle the Safari callback", []string{xID}},
		{"zh negated buyao fenpei", "不要分配给 " + x, nil},
		{"zh negated bie jiaogei", "别交给 " + x + " 处理", nil},
		{"zh negated buyong zhipai", "不用指派给 " + x, nil},
		{"zh historical retrospective clause", "复盘昨天交给 " + x + " 处理的故障", nil},
		{"zh historical relative task", "排查上次分配给 " + x + " 的任务", nil},
		{"en negated do not assign", "Do not assign to " + x, nil},
		{"en negated dont have handle", "Don't have " + x + " handle this", nil},
		{"en historical assigned to", "Review the bug assigned to " + x + " yesterday", nil},
		{"zh topical only", "查一下 " + x + " 上次部署失败原因", nil},
		{"zh cc only", "优化首页，cc " + y, nil},
		{"zh chaosong only", "优化首页，抄送 " + y, nil},
		{"en topical review", "Review " + x + "'s PR and let " + y + " know", nil},
		{"inline code excluded", "Document `assign to " + x + "` syntax", nil},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := extractQuickCreateAssigneeMentions(tc.prompt)
			if len(got) != len(tc.wantIDs) {
				t.Fatalf("extractQuickCreateAssigneeMentions(%q) = %+v, want %v", tc.prompt, got, tc.wantIDs)
			}
			for i, id := range tc.wantIDs {
				if got[i].ID != id {
					t.Errorf("got[%d].ID = %q, want %q", i, got[i].ID, id)
				}
			}
		})
	}
}
