// Package platformusage holds the platform management board's own rules
// (VTX-380): how a workspace is grouped into a company, how the workspace
// scope filter resolves, how a project's risk is named and how commit origins
// fold into an agent share. The handler calls into this package; nothing here
// touches the database.
package platformusage

import "strings"

// Company is the company a workspace belongs to, decided by the email domain
// of its owner. All is the unfiltered choice.
type Company string

const (
	CompanyAll     Company = "all"
	CompanyPoisson Company = "poisson"
	CompanyHustcad Company = "hustcad"
	CompanyOther   Company = "other"
)

// companyDomains maps an owner email domain to its company. Anything else,
// including a workspace with no owner email, belongs to CompanyOther.
var companyDomains = map[string]Company{
	"poissonsoft.com": CompanyPoisson,
	"hustcad.com":     CompanyHustcad,
}

// ParseCompany validates the `company` query parameter. An empty value is the
// default, CompanyAll; any other unknown value is invalid.
func ParseCompany(raw string) (Company, bool) {
	switch Company(strings.ToLower(strings.TrimSpace(raw))) {
	case "", CompanyAll:
		return CompanyAll, true
	case CompanyPoisson:
		return CompanyPoisson, true
	case CompanyHustcad:
		return CompanyHustcad, true
	case CompanyOther:
		return CompanyOther, true
	}
	return "", false
}

// CompanyOfEmail names the company an owner email belongs to. An empty email,
// a value without a domain or a domain outside the map is CompanyOther.
func CompanyOfEmail(email string) Company {
	normalized := strings.ToLower(strings.TrimSpace(email))
	at := strings.LastIndex(normalized, "@")
	if at < 0 || at == len(normalized)-1 {
		return CompanyOther
	}
	if company, ok := companyDomains[normalized[at+1:]]; ok {
		return company
	}
	return CompanyOther
}

// Matches reports whether a workspace whose owner email is ownerEmail is in
// this company. CompanyAll matches every workspace.
func (c Company) Matches(ownerEmail string) bool {
	return c == CompanyAll || CompanyOfEmail(ownerEmail) == c
}
