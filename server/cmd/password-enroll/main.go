// Command password-enroll issues an existing member's initial activation secret.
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
	code, digest := auth.NewActivation()
	count, err := db.New(tx).PreparePasswordActivation(ctx, db.PreparePasswordActivationParams{Email: strings.TrimSpace(email), ActivationDigest: digest})
	if err != nil || count != 1 {
		return errors.New("member unavailable, already activated, or migration incomplete")
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return errors.New("cannot create new private activation file")
	}
	_, writeErr := fmt.Fprintln(f, code)
	syncErr := f.Sync()
	closeErr := f.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil {
		return errors.New("activation file incomplete; retry with a new path")
	}
	if err := tx.Commit(ctx); err != nil {
		return errors.New("activation commit unconfirmed; retry with a new path to replace the pending code")
	}
	return nil
}
