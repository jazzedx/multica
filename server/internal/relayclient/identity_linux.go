package relayclient

import (
	"crypto/rand"
	"errors"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

func openRelayDirectory(path string, create bool) (*os.File, error) {
	if create {
		if err := os.MkdirAll(path, 0700); err != nil {
			return nil, err
		}
	}
	fd, err := unix.Open(path, unix.O_PATH|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	dir := os.NewFile(uintptr(fd), path)
	info, err := dir.Stat()
	if err != nil || !ownerPrivate(info) {
		dir.Close()
		return nil, errors.New("relay directory must be owned by the current user with mode 0700")
	}
	return dir, nil
}

// The SSH trust store may be publicly readable. Its contents and directory
// entries must still be controlled by the local user or root.
func openKnownHosts(home string) (*os.File, error) {
	dir, err := openFileAt(unix.AT_FDCWD, home, unix.O_PATH|unix.O_DIRECTORY)
	if err != nil {
		return nil, err
	}
	for _, child := range []string{".ssh", "known_hosts"} {
		if err := checkTrustHandle(dir); err != nil {
			dir.Close()
			return nil, err
		}
		flags := unix.O_RDONLY | unix.O_NONBLOCK
		if child == ".ssh" {
			flags = unix.O_PATH | unix.O_DIRECTORY
		}
		next, err := openFileAt(int(dir.Fd()), child, flags)
		dir.Close()
		if err != nil {
			return nil, err
		}
		dir = next
	}
	info, err := dir.Stat()
	if err != nil || !info.Mode().IsRegular() {
		dir.Close()
		return nil, errors.New("known_hosts requires a regular file")
	}
	if err := checkTrustHandle(dir); err != nil {
		dir.Close()
		return nil, err
	}
	return dir, nil
}

func checkTrustHandle(f *os.File) error {
	info, err := f.Stat()
	if err != nil {
		return err
	}
	uid := info.Sys().(*syscall.Stat_t).Uid
	if info.Mode().Perm()&0022 != 0 || (uid != 0 && uid != uint32(os.Geteuid())) {
		return errors.New("SSH trust store permits untrusted changes")
	}
	return nil
}

func openCredentialFile(path string) (*os.File, error) {
	return openFileAt(unix.AT_FDCWD, path, unix.O_RDONLY|unix.O_NONBLOCK)
}

func openPrivateFileAt(dir *os.File, name string) (*os.File, error) {
	return openFileAt(int(dir.Fd()), name, unix.O_RDONLY|unix.O_NONBLOCK)
}

func openFileAt(dirfd int, name string, flags int) (*os.File, error) {
	fd, err := unix.Openat(dirfd, name, flags|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0600)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: name, Err: err}
	}
	return os.NewFile(uintptr(fd), name), nil
}

func createIdentityTemp(dir *os.File) (*os.File, error) {
	return openFileAt(int(dir.Fd()), ".enroll-"+rand.Text(), unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL)
}

func discardIdentityTemp(dir, f *os.File) {
	_ = unix.Unlinkat(int(dir.Fd()), f.Name(), 0)
}

func publishIdentity(dir, f *os.File) error {
	return unix.Renameat(int(dir.Fd()), f.Name(), int(dir.Fd()), "identity")
}

func checkPrivateHandle(f *os.File) error {
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || !ownerPrivate(info) {
		return errors.New("relay identity must be owned by the current user with mode 0600")
	}
	return nil
}
func ownerPrivate(info os.FileInfo) bool {
	return info.Mode().Perm()&0077 == 0 && info.Sys().(*syscall.Stat_t).Uid == uint32(os.Geteuid())
}
func protect(data []byte) ([]byte, error)   { return data, nil }
func unprotect(data []byte) ([]byte, error) { return data, nil }
