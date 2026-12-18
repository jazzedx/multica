package gitlabgroup

import "testing"

func TestValidPath(t *testing.T) {
	for path, want := range map[string]bool{
		"group":               true,
		"group/sub/project.x": true,
		"_g/p-1":              true,
		"":                    false,
		"/group":              false,
		"group/":              false,
		"group/../escape":     false,
		"group/.hidden":       false,
		"group//project":      false,
		"group/pro ject":      false,
	} {
		if got := ValidPath(path); got != want {
			t.Errorf("ValidPath(%q) = %v, want %v", path, got, want)
		}
	}
}
