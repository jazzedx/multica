//go:build linux || windows

package relayclient

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/multica-ai/multica/server/internal/serverconn"
	"github.com/multica-ai/multica/server/internal/util"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
	"golang.org/x/net/http/httpguts"
)

// Configuration belongs to the local operator and is read once per run.
type resource struct {
	workspace        bool
	Server           *serverconn.Target `json:"server,omitempty"`
	ID               string             `json:"id"`
	Kind             string             `json:"kind"`
	Target           string             `json:"target"`
	Adapter          string             `json:"adapter,omitempty"`
	PersonalBasic    bool               `json:"personal_basic,omitempty"`
	CredentialHeader string             `json:"credential_header,omitempty"`
	CredentialFile   string             `json:"credential_file,omitempty"`
	Tools            []string           `json:"tools,omitempty"`
	Python           string             `json:"python,omitempty"`
	BundleDir        string             `json:"bundle_dir,omitempty"`
}

func canonicalUUID(s string) bool {
	id, err := util.ParseUUID(s)
	return err == nil && util.UUIDToString(id) == s
}

func strictJSON(data []byte, target any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(target); err != nil {
		return err
	}
	if dec.Decode(new(any)) != io.EOF {
		return errors.New("unexpected trailing JSON")
	}
	return nil
}

func privateData(path string, limit int64) ([]byte, error) {
	f, err := openCredentialFile(path)
	if err != nil {
		return nil, err
	}
	return readPrivateFile(f, limit)
}

func readSiteFile(path, name string, limit int64) ([]byte, error) {
	dir, err := openRelayDirectory(path, false)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	f, err := openPrivateFileAt(dir, name)
	if err != nil {
		return nil, err
	}
	return readPrivateFile(f, limit)
}

func readPrivateFile(f *os.File, limit int64) ([]byte, error) {
	defer f.Close()
	if err := checkPrivateHandle(f); err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, errors.New("invalid relay configuration file")
	}
	return data, nil
}

type siteResources struct {
	fixed                     map[string]resource
	trustSSHKnownHosts        bool
	trustWorkspaceConnections bool
}

func loadResources(dir string) (siteResources, error) {
	data, err := readSiteFile(dir, "resources.json", 1<<20)
	if os.IsNotExist(err) {
		return siteResources{trustWorkspaceConnections: true}, nil
	}
	if err != nil {
		return siteResources{}, err
	}
	var config struct {
		Resources []resource `json:"resources"`
		// A registered station already belongs to one server and was handed to
		// it by the operator, so workspace connections need no separate opt-in:
		// only an explicit false turns them off.
		TrustWorkspaceConnections *bool `json:"trust_workspace_connections"`
		TrustSSHKnownHosts        bool  `json:"trust_ssh_known_hosts"`
	}
	if strictJSON(data, &config) != nil {
		return siteResources{}, errors.New("invalid relay resources.json")
	}
	resources := make(map[string]resource, len(config.Resources))
	var bundle string
	for _, r := range config.Resources {
		if r.Kind == "server" && r.Server != nil {
			r.Server.Name = "server"
			if r.Server.Validate() != nil || r.ID != "" {
				return siteResources{}, errors.New("invalid fixed server resource")
			}
			r.ID = r.Server.RelayResourceID()
		}
		if !canonicalUUID(r.ID) || resources[r.ID].ID != "" || !validResource(r) {
			return siteResources{}, errors.New("invalid or duplicate entry in relay resources.json")
		}
		if r.Kind == "mcp" && r.Adapter != "" {
			var err error
			if r.BundleDir == "" {
				if bundle == "" {
					if bundle, err = adapterBundle(dir); err != nil {
						return siteResources{}, err
					}
				}
				r.BundleDir = bundle
			}
			if r.Python == "" {
				if r.Python, err = defaultPython(); err != nil {
					return siteResources{}, err
				}
			}
		}
		resources[r.ID] = r
	}
	workspace := config.TrustWorkspaceConnections == nil || *config.TrustWorkspaceConnections
	return siteResources{fixed: resources, trustSSHKnownHosts: config.TrustSSHKnownHosts, trustWorkspaceConnections: workspace}, nil
}

func validResource(r resource) bool {
	if r.Kind == "server" {
		return r.Server != nil && (!r.Server.Secure() || r.Server.Fingerprint != "") && r.Target == "" && r.Adapter == "" && !r.PersonalBasic && r.CredentialHeader == "" && r.CredentialFile == "" && len(r.Tools) == 0 && r.Python == "" && r.BundleDir == ""
	}
	if r.Server != nil {
		return false
	}
	if r.Adapter == "" {
		u, err := url.Parse(r.Target)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" {
			return false
		}
	} else if r.Target != "" {
		return false
	}
	if r.CredentialFile != "" && !filepath.IsAbs(r.CredentialFile) {
		return false
	}
	switch r.Kind {
	case "gitlab":
		return r.Adapter == "" && r.CredentialHeader == "" && r.Python == "" && r.BundleDir == ""
	case "mcp":
		switch r.Adapter {
		case "":
			return r.Python == "" && r.BundleDir == "" && (r.CredentialHeader == "" || safeCredentialHeader(r.CredentialHeader))
		case "ones", "ones-wiki", "confluence", "sonarqube", "devops", "rbt", "nexus":
			// Omitted python and bundle_dir select python on PATH and the bundle built into this binary.
			return (r.Python == "" || filepath.IsAbs(r.Python)) && (r.BundleDir == "" || filepath.IsAbs(r.BundleDir)) && r.CredentialHeader == ""
		}
	}
	return false
}

func safeCredentialHeader(name string) bool {
	name = http.CanonicalHeaderKey(name)
	// Restrict custom credentials to a named vendor header; forwarding headers can change routing.
	if name == "Authorization" || name == "Private-Token" || name == "Api-Key" {
		return true
	}
	if !httpguts.ValidHeaderFieldName(name) || !strings.HasPrefix(name, "X-") {
		return false
	}
	for _, prefix := range []string{"X-Forward", "X-Real-", "X-Original-", "X-Rewrite-", "X-Http-", "X-Method-", "X-Accel-", "X-Proxy-", "X-Host"} {
		if strings.HasPrefix(name, prefix) {
			return false
		}
	}
	return true
}

func (r resource) accepts(i relayprotocol.Invoke) bool {
	if i.Kind == relayprotocol.KBSyncKind {
		// A knowledge-base sync runs inside the station but reaches the same
		// site an adapter resource already stands for, so a sync may name that
		// resource instead of a separate one.
		return r.Kind == "mcp" && r.Adapter != "" && relayprotocol.IsKBSyncOperation(i.Operation)
	}
	if i.Kind != r.Kind || i.ResourceID != r.ID {
		return false
	}
	switch i.Kind {
	case "server":
		return relayprotocol.IsServerOperation(i.Operation)
	case "mcp":
		return i.Operation == "rpc"
	case "station":
		return i.Operation == "upgrade"
	case "gitlab":
		switch i.Operation {
		case "whoami", "list_projects", "token_scopes", "repository_activity", "discover_fetch", "discover_push", "fetch", "push", "merge_requests", "api":
			return true
		}
	}
	return false
}
