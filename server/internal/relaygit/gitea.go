package relaygit

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
)

// giteaAccount answers whoami and list_projects for Gitea and Forgejo in the
// GitLab shapes callers already parse, so a station serves every provider
// through one wire format.
func giteaAccount(ctx context.Context, client *http.Client, instance *url.URL, input Request, credential string) (*http.Response, error) {
	if input.Operation == WhoAmI {
		data, err := apiRequest(ctx, client, instance.JoinPath("api/v1/user"), credential, nil)
		if err != nil {
			return nil, err
		}
		var user struct {
			ID       int64  `json:"id"`
			Login    string `json:"login"`
			FullName string `json:"full_name"`
			Email    string `json:"email"`
		}
		if json.Unmarshal(data, &user) != nil || user.Login == "" {
			return nil, errors.New("invalid Gitea user response")
		}
		out, err := json.Marshal(map[string]any{"id": user.ID, "username": user.Login, "name": user.FullName, "email": user.Email})
		if err != nil {
			return nil, err
		}
		return jsonResponse(out), nil
	}
	endpoint := instance.JoinPath("api/v1/repos/search")
	params := url.Values{"limit": {"50"}, "sort": {"updated"}, "order": {"desc"}}
	if input.Query != "" {
		params.Set("q", input.Query)
	}
	endpoint.RawQuery = params.Encode()
	data, err := apiRequest(ctx, client, endpoint, credential, nil)
	if err != nil {
		return nil, err
	}
	var found struct {
		Data []struct {
			ID       int64  `json:"id"`
			FullName string `json:"full_name"`
		} `json:"data"`
	}
	if json.Unmarshal(data, &found) != nil {
		return nil, errors.New("invalid Gitea repository response")
	}
	projects := make([]map[string]any, 0, len(found.Data))
	for _, repo := range found.Data {
		projects = append(projects, map[string]any{"id": repo.ID, "path_with_namespace": repo.FullName})
	}
	out, err := json.Marshal(projects)
	if err != nil {
		return nil, err
	}
	return jsonResponse(out), nil
}
