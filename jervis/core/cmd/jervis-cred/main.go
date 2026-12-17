// Command jervis-cred manages Jervis's API key in Windows Credential Manager.
// The secret is read from stdin, never from an argument, so it does not appear
// in shell history or the process list. The stored value is never printed.
//
// Usage:
//
//	jervis-cred set [target]     read secret from stdin and store it
//	jervis-cred delete [target]  remove the stored secret
//	jervis-cred status [target]  report present or missing
//
// The default target is JERVIS:gemini.
package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/jervis/jervis/core/internal/secrets"
)

func main() {
	if err := run(os.Args[1:], os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "jervis-cred:", err)
		os.Exit(1)
	}
}

func run(args []string, stdin io.Reader, stdout io.Writer) error {
	if len(args) < 1 || len(args) > 2 {
		return errors.New("usage: jervis-cred <set|delete|status> [target]")
	}
	command := args[0]
	target := secrets.DefaultTarget
	if len(args) == 2 && strings.TrimSpace(args[1]) != "" {
		target = strings.TrimSpace(args[1])
	}
	store := secrets.NewCredentialStore()

	switch command {
	case "set":
		reader := bufio.NewReader(stdin)
		line, err := reader.ReadString('\n')
		if err != nil && !errors.Is(err, io.EOF) {
			return fmt.Errorf("read secret: %w", err)
		}
		secret := strings.TrimRight(line, "\r\n")
		if secret == "" {
			return errors.New("no secret provided on stdin")
		}
		if err := store.Set(target, secret); err != nil {
			return fmt.Errorf("store secret: %w", err)
		}
		fmt.Fprintln(stdout, "stored")
		return nil
	case "delete":
		if err := store.Delete(target); err != nil {
			return fmt.Errorf("delete secret: %w", err)
		}
		fmt.Fprintln(stdout, "deleted")
		return nil
	case "status":
		if _, err := store.Get(target); err != nil {
			if errors.Is(err, secrets.ErrNotFound) {
				fmt.Fprintln(stdout, "missing")
				return nil
			}
			return fmt.Errorf("read secret: %w", err)
		}
		fmt.Fprintln(stdout, "present")
		return nil
	default:
		return errors.New("usage: jervis-cred <set|delete|status> [target]")
	}
}
