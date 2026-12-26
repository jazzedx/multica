package handler

import "testing"

// intePLM-v20 sample: the workspace's members carry pinyin account logins
// while its git authors mix Chinese display names, pinyin shorthand and
// full pinyin. Every pair below was observed in the workspace's cached
// repository history and member table.
func intePLMv20Resolver() *codeAuthorResolver {
	r := newCodeAuthorResolver()
	members := []codeAuthorMember{
		{UserID: "u-caip", Name: "caip", Email: "caip@hustcad.com"},
		{UserID: "u-gongj", Name: "gongj", Email: "gongj@hustcad.com"},
		{UserID: "u-liuh", Name: "liuh", Email: "liuh@hustcad.com"},
		{UserID: "u-liusl", Name: "liusl", Email: "liusl@hustcad.com"},
		{UserID: "u-liusm", Name: "liusm", Email: "liusm@hustcad.com"},
		{UserID: "u-wanglh", Name: "wanglh", Email: "wanglh@hustcad.com"},
		{UserID: "u-wangy", Name: "wangy", Email: "wangy@hustcad.com"},
		{UserID: "u-wus", Name: "wus", Email: "wus@hustcad.com"},
		{UserID: "u-yangc", Name: "yangc", Email: "yangc@hustcad.com"},
		{UserID: "u-yangjing", Name: "yangjing", Email: "yangjing@hustcad.com"},
		{UserID: "u-yangy", Name: "yangy", Email: "yangy@hustcad.com"},
		{UserID: "u-zhangaj", Name: "zhangaj", Email: "zhangaj@hustcad.com"},
		{UserID: "u-qinsx", Name: "秦申学", Email: "qinsx@hustcad.com"},
		{UserID: "u-huli", Name: "huli", Email: "huli@hustcad.com"},
	}
	for _, m := range members {
		r.addMember(m)
	}
	return r
}

func TestCodeAuthorResolverPinyinSample(t *testing.T) {
	r := intePLMv20Resolver()
	cases := []struct {
		name         string
		author       string
		email        string
		wantUserID   string
		wantUserName string
	}{
		{"Chinese name with matching email local", "刘松林", "liusl@tysoft.com", "u-liusl", "liusl"},
		{"Chinese name only, surname full + given initials", "刘松林", "", "u-liusl", "liusl"},
		{"Chinese name only, surname full + given initials 2", "刘思敏", "", "u-liusm", "liusm"},
		{"Chinese name with space", "张 奥军", "", "u-zhangaj", "zhangaj"},
		{"Chinese name with space and email", "汪 洋", "wangy@tysoft", "u-wangy", "wangy"},
		{"Three-char name surname + initials", "王 林海", "wanglh@tysoft", "u-wanglh", "wanglh"},
		{"Two-char name surname + initial", "吴 帅", "wus@tysoft", "u-wus", "wus"},
		{"Two-char name surname + initial 2", "刘横", "liuh@tysoft", "u-liuh", "liuh"},
		{"Full pinyin member name", "杨晶", "yangj@tysoft.com", "u-yangjing", "yangjing"},
		{"Chinese member name exact", "秦申学", "", "u-qinsx", "秦申学"},
		{"Chinese member name from pinyin login", "qinsx", "", "u-qinsx", "秦申学"},
		{"Email local exact", "caipan", "caip@hustcad.com", "u-caip", "caip"},
		{"Login exact", "gongj", "gongj@hustcad.com", "u-gongj", "gongj"},
		{"Name exact over unmatched email local", "liuh", "liu@hustcad", "u-liuh", "liuh"},
		{"Pinyin login exact", "zhangaj", "zhangaj@hustcad.com", "u-zhangaj", "zhangaj"},
		{"Normalized spaces and case", "  Hu  Li ", "HULI@hustcad.com", "u-huli", "huli"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := r.resolve(tc.author, tc.email)
			if !ok {
				t.Fatalf("resolve(%q, %q) did not match, want %s", tc.author, tc.email, tc.wantUserID)
			}
			if got.UserID != tc.wantUserID || got.UserName != tc.wantUserName || got.Match != "rule" {
				t.Fatalf("resolve(%q, %q) = %+v, want user %s (%s) by rule", tc.author, tc.email, got, tc.wantUserID, tc.wantUserName)
			}
		})
	}
}

// An incomplete pinyin prefix shared by two members must stay unmatched rather
// than be pinned on whichever member is read first.
func TestCodeAuthorResolverAmbiguousPrefixStaysUnmatched(t *testing.T) {
	r := intePLMv20Resolver()
	for _, author := range []string{"liu", "刘", "wang", "yang"} {
		if got, ok := r.resolve(author); ok {
			t.Errorf("resolve(%q) = %+v, want no match (ambiguous prefix)", author, got)
		}
	}
}

func TestCodeAuthorResolverManualBindingWins(t *testing.T) {
	r := intePLMv20Resolver()
	// The rule would pick u-liusl; the admin pinned the author to u-wangy.
	r.addBinding("刘松林", "u-wangy")
	got, ok := r.resolve("刘松林", "liusl@tysoft.com")
	if !ok || got.UserID != "u-wangy" || got.Match != "manual" || got.UserName != "wangy" {
		t.Fatalf("manual binding lost: %+v ok=%v", got, ok)
	}
	// A binding can pin an author no rule matches.
	r.addBinding("Robot Builder", "u-huli")
	got, ok = r.resolve("Robot Builder")
	if !ok || got.UserID != "u-huli" || got.Match != "manual" {
		t.Fatalf("unmatched author not bound: %+v ok=%v", got, ok)
	}
	// The normalized key is what the binding is stored under.
	r2 := intePLMv20Resolver()
	r2.addBinding("张奥军", "u-wangy")
	if got, ok := r2.resolve("张 奥军"); !ok || got.UserID != "u-wangy" {
		t.Fatalf("normalized binding missed: %+v ok=%v", got, ok)
	}
}

func TestCodeAuthorIdentityKeysIncludePinyin(t *testing.T) {
	keys := codeAuthorIdentityKeys(codeAuthorMember{UserID: "u1", Name: "秦申学", Email: "qinsx@hustcad.com"})
	found := map[string]bool{}
	for _, key := range keys {
		found[key] = true
	}
	for _, key := range []string{"秦申学", "qinsx@hustcad.com", "qinsx", "qinshenxue", "qsx"} {
		if !found[key] {
			t.Errorf("identity keys %v missing %q", keys, key)
		}
	}
	if variants := pinyinNameVariants("张 奥军"); len(variants) == 0 {
		t.Error("pinyin variants for Chinese name with space are empty")
	}
	if variants := pinyinNameVariants("liu hao"); variants != nil {
		t.Errorf("non-Han name generated pinyin variants: %v", variants)
	}
}
