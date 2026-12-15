package serverconn

import "testing"

func TestVirtualPath(t *testing.T) {
	for _, bad := range []string{"../secret", "/a/../b", "//absolute", "/a\\b", "/abc\r\nRETR", "/*", "/.ssh/id_rsa", "/a;uname"} {
		if _, err := virtualPath(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
	for _, p := range []string{"", "/", "a/b", "/files/hello.txt"} {
		if _, err := virtualPath(p); err != nil {
			t.Errorf("rejected %q", p)
		}
	}
}
func TestOperationRejectsOverrides(t *testing.T) {
	for _, op := range []Operation{{Operation: "exec"}, {Operation: "sample", Path: "/etc"}, {Operation: "read", Path: "/"}} {
		if err := op.Validate(); err == nil {
			t.Errorf("accepted %+v", op)
		}
	}
}
