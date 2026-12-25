package main

import (
	"os"
	"syscall"
)

// restartRelay replaces this process with the upgraded executable, keeping
// its PID, arguments, environment and supervisor.
func restartRelay(path string) error {
	return syscall.Exec(path, os.Args, os.Environ())
}
