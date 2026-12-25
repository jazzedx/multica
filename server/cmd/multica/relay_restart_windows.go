package main

import (
	"os"
	"os/exec"
)

// restartRelay starts the upgraded executable with this process's arguments
// and standard streams; the caller then exits.
func restartRelay(path string) error {
	child := exec.Command(path, os.Args[1:]...)
	child.Stdin, child.Stdout, child.Stderr = os.Stdin, os.Stdout, os.Stderr
	child.Env = os.Environ()
	if err := child.Start(); err != nil {
		return err
	}
	return child.Process.Release()
}
