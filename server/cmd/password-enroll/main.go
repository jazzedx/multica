// Command password-enroll sets an existing member's first local password.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/auth"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func main() {
	email := flag.String("email", "", "existing member's exact email address")
	out := flag.String("out", "", "new secret file in a private directory")
	flag.Parse()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := enroll(ctx, os.Getenv("DATABASE_URL"), *email, *out); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func enroll(ctx context.Context, dsn, email, path string) error {
	if dsn == "" || !strings.Contains(email, "@") || path == "" {
		return errors.New("provide DATABASE_URL, -email and -out")
	}
	dir, err := os.Stat(filepath.Dir(path))
	if err != nil || !dir.IsDir() || dir.Mode().Perm()&0077 != 0 {
		return errors.New("output requires a private directory (mode 0700)")
	}
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		return errors.New("database connection failed")
	}
	defer conn.Close(ctx)
	tx, err := conn.Begin(ctx)
	if err != nil {
		return errors.New("database transaction failed")
	}
	defer tx.Rollback(ctx)
	initial := auth.NewTemporaryPassword()
	count, err := db.New(tx).InitializeMemberPassword(ctx, db.InitializeMemberPasswordParams{
		Email: strings.TrimSpace(email), PasswordVerifier: auth.HashPassword(initial),
	})
	if err != nil || count != 1 {
		return errors.New("member unavailable, password already set, or migration incomplete")
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return errors.New("cannot create new private password file")
	}
	_, writeErr := fmt.Fprintln(f, initial)
	syncErr := f.Sync()
	closeErr := f.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil {
		return errors.New("password file incomplete; retry with a new path")
	}
	// Persist the new directory entry before the password becomes usable.
	directory, err := os.Open(filepath.Dir(path))
	if err != nil {
		return errors.New("cannot open password directory for sync")
	}
	defer directory.Close()
	if err := directory.Sync(); err != nil {
		return errors.New("cannot sync password directory")
	}
	if err := tx.Commit(ctx); err != nil {
		return errors.New("password commit unconfirmed; retain the private file and verify enrollment before retrying")
	}
	return nil
}
