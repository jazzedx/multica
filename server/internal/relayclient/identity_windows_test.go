package relayclient

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func fixtureDACL(t *testing.T, path, entries string) {
	t.Helper()
	sd, err := windows.SecurityDescriptorFromString("D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)" + entries)
	if err != nil {
		t.Fatal(err)
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		t.Fatal(err)
	}
	if err := windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil); err != nil {
		t.Fatal(err)
	}
}

func TestWindowsPrivateDataRejectsSharedAccess(t *testing.T) {
	dir := t.TempDir()
	fixtureDACL(t, dir, "(A;OICIIO;FA;;;CO)")
	path := filepath.Join(dir, "fixture")
	if err := os.WriteFile(path, []byte("synthetic"), 0600); err != nil {
		t.Fatal(err)
	}
	if data, err := privateData(path, 64); err != nil || string(data) != "synthetic" {
		t.Fatalf("read inherited private file: %v", err)
	}
	for _, rights := range []string{"FR", "FW", "WD", "WO", "SD"} {
		fixtureDACL(t, path, "(A;;"+rights+";;;BU)")
		if _, err := privateData(path, 64); err == nil {
			t.Errorf("accepted untrusted %s grant", rights)
		}
	}
	fixtureDACL(t, path, "")
	fixtureDACL(t, dir, "(A;;0x40;;;BU)") // FILE_DELETE_CHILD
	if _, err := privateData(path, 64); err == nil {
		t.Fatal("accepted replaceable credential")
	}
	if _, err := loadResources(dir); err == nil {
		t.Fatal("accepted replaceable resource directory")
	}
}

func TestWindowsPrivateDescriptorPolicy(t *testing.T) {
	const userID = "S-1-5-21-101-102-103-1001"
	user, err := windows.StringToSid(userID)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, descriptor string
		allowed          bool
	}{
		{"profile inheritance", "O:" + userID + "D:(A;ID;FA;;;" + userID + ")(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;OICIIO;FA;;;CO)", true},
		{"system owner", "O:SYD:(A;;FA;;;SY)", true},
		{"admins owner", "O:BAD:(A;;FA;;;BA)", true},
		{"foreign owner", "O:S-1-5-21-101-102-103-1002D:(A;;FA;;;" + userID + ")", false},
		{"null DACL", "O:" + userID + "D:NO_ACCESS_CONTROL", false},
		{"inherited shared read", "O:" + userID + "D:(A;ID;FR;;;BU)", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sd, err := windows.SecurityDescriptorFromString(tc.descriptor)
			if err != nil {
				t.Fatal(err)
			}
			if err := checkPrivateACL(sd, user); (err == nil) != tc.allowed {
				t.Fatalf("allowed=%t, err=%v", tc.allowed, err)
			}
		})
	}
}

func TestWindowsCreateAndPublishPrivateIdentity(t *testing.T) {
	base := t.TempDir()
	fixtureDACL(t, base, "(A;OICI;FR;;;BU)")
	path := filepath.Join(base, ".multica", "profiles", "fixture", "relay")
	dir, err := openRelayDirectory(path, true)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	assertProtected := func(f *os.File) {
		t.Helper()
		sd, err := windows.GetSecurityInfo(windows.Handle(f.Fd()), windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			t.Fatal(err)
		}
		control, _, err := sd.Control()
		if err != nil || control&windows.SE_DACL_PROTECTED == 0 {
			t.Fatal("DACL must be protected at creation")
		}
	}
	assertProtected(dir)
	unused, err := createIdentityTemp(dir)
	if err != nil {
		t.Fatal(err)
	}
	discardIdentityTemp(dir, unused)
	unused.Close()
	if _, err := os.Stat(unused.Name()); !os.IsNotExist(err) {
		t.Fatalf("temporary identity cleanup: %v", err)
	}
	for _, content := range []string{"first", "second"} {
		f, err := createIdentityTemp(dir)
		if err != nil {
			t.Fatal(err)
		}
		func() {
			defer f.Close()
			if _, err := f.WriteString(content); err != nil {
				t.Fatal(err)
			}
			if err := publishIdentity(dir, f); err != nil {
				t.Fatal(err)
			}
		}()
		f, err = openPrivateFileAt(dir, "identity")
		if err != nil {
			t.Fatal(err)
		}
		assertProtected(f)
		b, err := readPrivateFile(f, 64)
		if err != nil || string(b) != content {
			t.Fatalf("read back identity: %v", err)
		}
	}
}

func TestWindowsPrivateReadPinsFileAndDirectory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "site")
	dir, err := openRelayDirectory(path, true)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	name := filepath.Join(path, "resources.json")
	if err := os.WriteFile(name, []byte(`{"resources":[]}`), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := openPrivateFileAt(dir, "resources.json")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	for _, pinned := range []string{name, path} {
		if err := os.Rename(pinned, pinned+"-moved"); err == nil {
			t.Fatal("renamed pinned object")
		}
	}
	if w, err := os.OpenFile(name, os.O_WRONLY, 0); err == nil {
		w.Close()
		t.Fatal("opened writer during private read")
	}
}

func TestWindowsRejectsReparsePoints(t *testing.T) {
	base := t.TempDir()
	target := filepath.Join(base, "target")
	if err := os.Mkdir(target, 0700); err != nil {
		t.Fatal(err)
	}
	fixtureDACL(t, target, "")
	if err := os.WriteFile(filepath.Join(target, "resources.json"), []byte(`{"resources":[]}`), 0600); err != nil {
		t.Fatal(err)
	}
	// NTFS junctions can be created without the symbolic-link privilege. Arguments are fixed names relative to our fixture.
	cmd := exec.Command("cmd.exe", "/d", "/c", "mklink", "/j", "junction", "target")
	cmd.Dir = base
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{filepath.Join(base, "junction"), filepath.Join(base, "junction", "nested")} {
		if dir, err := openRelayDirectory(path, true); err == nil {
			dir.Close()
			t.Fatal("opened junction")
		}
	}
	link := filepath.Join(target, "file-link")
	t.Run("file symlink", func(t *testing.T) {
		if err := os.Symlink(filepath.Join(target, "resources.json"), link); errors.Is(err, windows.ERROR_PRIVILEGE_NOT_HELD) {
			t.Skip("test token lacks the symbolic-link privilege")
		} else if err != nil {
			t.Fatal(err)
		}
		if _, err := privateData(link, 64); err == nil {
			t.Fatal("opened file symlink")
		}
	})
}
