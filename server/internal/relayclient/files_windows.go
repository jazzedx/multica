package relayclient

import (
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

func trustedSID(sid, user *windows.SID) bool {
	return sid != nil && (sid.Equals(user) || sid.IsWellKnown(windows.WinBuiltinAdministratorsSid) || sid.IsWellKnown(windows.WinLocalSystemSid))
}

func checkPrivateACL(sd *windows.SECURITY_DESCRIPTOR, user *windows.SID) error {
	owner, _, err := sd.Owner()
	if err != nil || !trustedSID(owner, user) {
		return errors.New("relay file or directory has an untrusted owner")
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		return errors.New("relay file or directory requires a private DACL")
	}
	for i := uint16(0); i < dacl.AceCount; i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, uint32(i), &ace); err != nil {
			return err
		}
		// Inherit-only entries (including CREATOR OWNER on a profile) do not grant access to this object. Each child is checked separately.
		if ace.Header.AceFlags&windows.INHERIT_ONLY_ACE != 0 || ace.Header.AceType == windows.ACCESS_DENIED_ACE_TYPE {
			continue
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE {
			return errors.New("unsupported access entry on relay file or directory")
		}
		sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		if trustedSID(sid, user) || sid.IsWellKnown(windows.WinCreatorOwnerRightsSid) {
			continue
		}
		// Harmless attribute inspection neither exposes contents nor permits replacement.
		if ace.Mask & ^windows.ACCESS_MASK(windows.READ_CONTROL|windows.SYNCHRONIZE|windows.FILE_READ_ATTRIBUTES) != 0 {
			return errors.New("relay file or directory grants access to an untrusted principal")
		}
	}
	return nil
}

func checkPrivateHandle(f *os.File) error {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return err
	}
	sd, err := windows.GetSecurityInfo(windows.Handle(f.Fd()), windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	return checkPrivateACL(sd, user.User.Sid)
}

func privateDescriptor() (*windows.SECURITY_DESCRIPTOR, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, err
	}
	// Explicitly grant the token user access even when its default owner is Administrators.
	return windows.SecurityDescriptorFromString("D:P(A;OICI;FA;;;" + user.User.Sid.String() + ")(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)")
}

// Open relative to a directory handle. The kernel rejects intermediate reparses;
// opening the leaf itself also lets us reject tags which do not redirect lookup.
func openRelative(dir *os.File, name string, access, disposition, options uint32, sd *windows.SECURITY_DESCRIPTOR) (*os.File, error) {
	if name == "." || filepath.Base(name) != name || !filepath.IsLocal(name) {
		return nil, errors.New("invalid relay file path")
	}
	ntName, err := windows.NewNTUnicodeString(name)
	if err != nil {
		return nil, err
	}
	oa := windows.OBJECT_ATTRIBUTES{ObjectName: ntName, RootDirectory: windows.Handle(dir.Fd()), Attributes: windows.OBJ_CASE_INSENSITIVE | windows.OBJ_DONT_REPARSE, SecurityDescriptor: sd}
	oa.Length = uint32(unsafe.Sizeof(oa))
	var h windows.Handle
	share := uint32(windows.FILE_SHARE_READ)
	if options&windows.FILE_DIRECTORY_FILE != 0 {
		share |= windows.FILE_SHARE_WRITE
	}
	err = windows.NtCreateFile(&h, access|windows.SYNCHRONIZE, &oa, &windows.IO_STATUS_BLOCK{}, nil, 0, share, disposition, options|windows.FILE_OPEN_REPARSE_POINT|windows.FILE_SYNCHRONOUS_IO_NONALERT, 0, 0)
	if status, ok := err.(windows.NTStatus); ok {
		err = status.Errno()
	}
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: name, Err: err}
	}
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		windows.CloseHandle(h)
		return nil, &os.PathError{Op: "inspect", Path: name, Err: err}
	}
	if info.FileAttributes&(windows.FILE_ATTRIBUTE_REPARSE_POINT|windows.FILE_ATTRIBUTE_DEVICE) != 0 {
		windows.CloseHandle(h)
		return nil, &os.PathError{Op: "inspect", Path: name, Err: errors.New("unexpected reparse point or device")}
	}
	return os.NewFile(uintptr(h), filepath.Join(dir.Name(), name)), nil
}

func openRelayDirectory(path string, create bool) (*os.File, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	// Normalize extended-length drive and UNC paths, keeping device namespaces out of site configuration.
	if len(path) >= 8 && strings.EqualFold(path[:8], `\\?\UNC\`) {
		path = `\\` + path[8:]
	} else if strings.HasPrefix(path, `\\?\`) && len(path) >= 7 && path[5:7] == `:\` {
		path = path[4:]
	} else if strings.HasPrefix(path, `\\.\`) || strings.HasPrefix(path, `\\?\`) {
		return nil, errors.New("relay directory requires a filesystem path")
	}
	volume := filepath.VolumeName(path)
	rootName := volume + `\`
	wide, err := windows.UTF16PtrFromString(rootName)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateFile(wide, windows.FILE_TRAVERSE|windows.FILE_READ_ATTRIBUTES, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, err
	}
	root := os.NewFile(uintptr(h), rootName)
	kind, err := windows.GetFileType(h)
	if err != nil || kind != windows.FILE_TYPE_DISK {
		root.Close()
		return nil, errors.New("relay directory requires a disk filesystem")
	}
	parent := root
	parts := strings.Split(strings.TrimPrefix(path, rootName), `\`)
	var sd *windows.SECURITY_DESCRIPTOR
	for i, part := range parts {
		access := uint32(windows.FILE_TRAVERSE | windows.FILE_READ_ATTRIBUTES)
		if i == len(parts)-1 {
			access |= windows.READ_CONTROL
		}
		child, err := openRelative(parent, part, access, windows.FILE_OPEN, windows.FILE_DIRECTORY_FILE, nil)
		if create && os.IsNotExist(err) {
			if sd == nil {
				sd, err = privateDescriptor()
				if err != nil {
					parent.Close()
					return nil, err
				}
			}
			child, err = openRelative(parent, part, access, windows.FILE_OPEN_IF, windows.FILE_DIRECTORY_FILE, sd)
		}
		parent.Close()
		if err != nil {
			return nil, err
		}
		parent = child
	}
	if err := checkPrivateHandle(parent); err != nil {
		parent.Close()
		return nil, err
	}
	return parent, nil
}

func openKnownHosts(home string) (*os.File, error) {
	f, err := openCredentialFile(filepath.Join(home, ".ssh", "known_hosts"))
	if err != nil {
		return nil, err
	}
	if err := checkPrivateHandle(f); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func openCredentialFile(path string) (*os.File, error) {
	dir, err := openRelayDirectory(filepath.Dir(path), false)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	return openPrivateFileAt(dir, filepath.Base(path))
}

func openPrivateFileAt(dir *os.File, name string) (*os.File, error) {
	return openRelative(dir, name, windows.FILE_GENERIC_READ, windows.FILE_OPEN, windows.FILE_NON_DIRECTORY_FILE, nil)
}

func createIdentityTemp(dir *os.File) (*os.File, error) {
	sd, err := privateDescriptor()
	if err != nil {
		return nil, err
	}
	return openRelative(dir, ".enroll-"+rand.Text(), windows.FILE_GENERIC_WRITE|windows.FILE_READ_ATTRIBUTES|windows.DELETE, windows.FILE_CREATE, windows.FILE_NON_DIRECTORY_FILE, sd)
}

func discardIdentityTemp(_ *os.File, f *os.File) {
	pending := byte(1)
	_ = windows.SetFileInformationByHandle(windows.Handle(f.Fd()), windows.FileDispositionInfo, &pending, 1)
}

func publishIdentity(dir, f *os.File) error {
	// FILE_RENAME_INFORMATION with a fixed UTF-16 destination. Both source and destination directory are pinned by handle.
	info := struct {
		ReplaceIfExists uint32
		RootDirectory   windows.Handle
		FileNameLength  uint32
		FileName        [8]uint16
	}{ReplaceIfExists: 1, RootDirectory: windows.Handle(dir.Fd()), FileNameLength: 16, FileName: [8]uint16{'i', 'd', 'e', 'n', 't', 'i', 't', 'y'}}
	return windows.NtSetInformationFile(windows.Handle(f.Fd()), &windows.IO_STATUS_BLOCK{}, (*byte)(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)), windows.FileRenameInformation)
}
