package repository

import (
	"net/url"
	"regexp"
	"slices"
	"strings"
)

var githubPath = regexp.MustCompile(`^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`)

// githubRepositoryURL returns only the repository address. Remote credentials,
// query parameters and fragments are never copied into snapshots.
func githubRepositoryURL(remote string, aliases ...string) string {
	remote = strings.TrimSpace(remote)
	var path string
	host, scpPath, scp := strings.Cut(strings.TrimPrefix(remote, "git@"), ":")
	if strings.HasPrefix(remote, "git@") && scp {
		if !strings.EqualFold(host, "github.com") && !slices.Contains(aliases, strings.ToLower(host)) {
			return ""
		}
		path = scpPath
	} else {
		u, err := url.Parse(remote)
		if err != nil || u.Opaque != "" {
			return ""
		}
		host := strings.ToLower(u.Hostname())
		switch {
		case u.Scheme == "https" && host == "github.com" && (u.Port() == "" || u.Port() == "443"):
		case u.Scheme == "ssh" && (host == "github.com" || slices.Contains(aliases, host)) && (u.Port() == "" || u.Port() == "22"):
		case u.Scheme == "ssh" && host == "ssh.github.com" && u.Port() == "443":
		default:
			return ""
		}
		path = strings.TrimPrefix(u.EscapedPath(), "/")
	}
	path = strings.TrimSuffix(strings.TrimSuffix(path, "/"), ".git")
	address := "https://github.com/" + path
	if !validGitHubURL(address) {
		return ""
	}
	return address
}

func validGitHubURL(address string) bool {
	path, ok := strings.CutPrefix(address, "https://github.com/")
	_, name, _ := strings.Cut(path, "/")
	return ok && githubPath.MatchString(path) && name != "." && name != ".."
}
