package platformusage

import "testing"

func TestParseCompany(t *testing.T) {
	cases := []struct {
		raw   string
		want  Company
		valid bool
	}{
		{"", CompanyAll, true},
		{"all", CompanyAll, true},
		{"poisson", CompanyPoisson, true},
		{"hustcad", CompanyHustcad, true},
		{"other", CompanyOther, true},
		{" POISSON ", CompanyPoisson, true},
		{"acme", "", false},
		{"poissonsoft.com", "", false},
	}
	for _, tc := range cases {
		got, ok := ParseCompany(tc.raw)
		if ok != tc.valid || got != tc.want {
			t.Errorf("ParseCompany(%q) = (%q, %v), want (%q, %v)", tc.raw, got, ok, tc.want, tc.valid)
		}
	}
}

func TestCompanyOfEmail(t *testing.T) {
	cases := []struct {
		email string
		want  Company
	}{
		{"alice@poissonsoft.com", CompanyPoisson},
		{"Alice@PoissonSoft.com", CompanyPoisson},
		{"bob@hustcad.com", CompanyHustcad},
		{"carol@example.com", CompanyOther},
		{"", CompanyOther},
		{"nobody", CompanyOther},
		{"trailing@", CompanyOther},
	}
	for _, tc := range cases {
		if got := CompanyOfEmail(tc.email); got != tc.want {
			t.Errorf("CompanyOfEmail(%q) = %q, want %q", tc.email, got, tc.want)
		}
	}
}

func TestCompanyMatches(t *testing.T) {
	if !CompanyAll.Matches("") {
		t.Error("all must match a workspace without an owner email")
	}
	if CompanyOther.Matches("alice@poissonsoft.com") {
		t.Error("other must not match a known domain")
	}
	if !CompanyOther.Matches("carol@example.com") || !CompanyOther.Matches("") {
		t.Error("other must match unknown domains and missing emails")
	}
	if !CompanyPoisson.Matches("alice@poissonsoft.com") || CompanyPoisson.Matches("bob@hustcad.com") {
		t.Error("poisson must match only its own domain")
	}
}
