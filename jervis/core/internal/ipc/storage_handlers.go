// Storage-backed RPC methods: project files, autosave, export bytes and
// settings. Every payload is validated either by the project schema or by the
// storage layer before it touches disk.
package ipc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jervis/jervis/core/internal/schema"
	"github.com/jervis/jervis/core/internal/storage"
)

func (s *Server) handleStorage(ctx context.Context, out *wsWriter, req schema.RequestEnvelope) bool {
	store := s.cfg.Storage
	if store == nil {
		return false
	}

	decode := func(target any) error {
		raw, err := json.Marshal(req.Params)
		if err != nil {
			return err
		}
		return json.Unmarshal(raw, target)
	}

	switch req.Method {
	case "project.save", "project.autosave":
		var params struct {
			Project json.RawMessage `json:"project"`
		}
		if err := decode(&params); err != nil || len(params.Project) == 0 {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "project.save needs a project object")
			return true
		}
		var (
			saved storage.SavedProject
			err   error
		)
		if req.Method == "project.save" {
			saved, err = store.Save(params.Project)
		} else {
			saved, err = store.Autosave(params.Project)
		}
		if err != nil {
			s.writeStorageError(ctx, out, req.ID, err)
			return true
		}
		s.writeResult(ctx, out, req.ID, saved)

	case "project.open":
		var params struct {
			ID string `json:"id"`
		}
		if err := decode(&params); err != nil || params.ID == "" {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "project.open needs an id")
			return true
		}
		project, err := store.Open(params.ID)
		if err != nil {
			s.writeStorageError(ctx, out, req.ID, err)
			return true
		}
		s.writeResult(ctx, out, req.ID, project)

	case "project.list":
		projects, err := store.List()
		if err != nil {
			s.writeStorageError(ctx, out, req.ID, err)
			return true
		}
		s.writeResult(ctx, out, req.ID, map[string]any{"projects": projects})

	case "project.delete":
		var params struct {
			ID string `json:"id"`
		}
		if err := decode(&params); err != nil || params.ID == "" {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "project.delete needs an id")
			return true
		}
		if err := store.Delete(params.ID); err != nil {
			s.writeStorageError(ctx, out, req.ID, err)
			return true
		}
		s.writeResult(ctx, out, req.ID, map[string]any{"deleted": true})

	case "project.recoveries":
		recoveries, err := store.Recoveries()
		if err != nil {
			s.writeStorageError(ctx, out, req.ID, err)
			return true
		}
		s.writeResult(ctx, out, req.ID, map[string]any{"recoveries": recoveries})

	case "project.discardRecovery":
		var params struct {
			ID string `json:"id"`
		}
		if err := decode(&params); err != nil || params.ID == "" {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "project.discardRecovery needs an id")
			return true
		}
		if err := store.DiscardAutosave(params.ID); err != nil {
			s.writeStorageError(ctx, out, req.ID, err)
			return true
		}
		s.writeResult(ctx, out, req.ID, map[string]any{"discarded": true})

	case "export.write":
		var params struct {
			Filename string `json:"filename"`
			Data     []byte `json:"data"`
		}
		if err := decode(&params); err != nil || len(params.Data) == 0 {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "export.write needs a filename and data")
			return true
		}
		path, err := store.WriteExport(params.Filename, params.Data)
		if err != nil {
			s.writeStorageError(ctx, out, req.ID, err)
			return true
		}
		s.writeResult(ctx, out, req.ID, map[string]any{
			"path":  path,
			"bytes": len(params.Data),
		})

	case "settings.get":
		var params struct {
			Key string `json:"key"`
		}
		if err := decode(&params); err != nil || params.Key == "" {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "settings.get needs a key")
			return true
		}
		value, err := store.Setting(params.Key)
		if err != nil {
			if errors.Is(err, storage.ErrNotFound) {
				s.writeResult(ctx, out, req.ID, map[string]any{"key": params.Key, "value": nil})
				return true
			}
			s.writeStorageError(ctx, out, req.ID, err)
			return true
		}
		s.writeResult(ctx, out, req.ID, map[string]any{"key": params.Key, "value": value})

	case "settings.set":
		var params struct {
			Key   string          `json:"key"`
			Value json.RawMessage `json:"value"`
		}
		if err := decode(&params); err != nil || params.Key == "" || len(params.Value) == 0 {
			s.writeError(ctx, out, req.ID, CodeInvalidParams, "settings.set needs a key and value")
			return true
		}
		if err := store.SetSetting(params.Key, params.Value); err != nil {
			s.writeStorageError(ctx, out, req.ID, err)
			return true
		}
		s.writeResult(ctx, out, req.ID, map[string]any{"ok": true})

	default:
		return false
	}
	return true
}

func (s *Server) writeStorageError(ctx context.Context, out *wsWriter, id string, err error) {
	switch {
	case errors.Is(err, storage.ErrNotFound):
		s.writeError(ctx, out, id, CodeInvalidParams, "not found")
	case errors.Is(err, storage.ErrInvalidProject):
		s.writeError(ctx, out, id, CodeInvalidParams, err.Error())
	default:
		s.cfg.Logger.Warn("storage failure", "err", err)
		s.writeError(ctx, out, id, CodeInternal, fmt.Sprintf("storage error: %v", err))
	}
}
