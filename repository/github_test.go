package repository

import "testing"

func TestGitHubRepositoryURL(t *testing.T) {
	const want = "https://github.com/example/repo"
	for _, remote := range []string{
		"https://github.com/example/repo",
		"https://user:fixture@github.com/example/repo.git?token=fixture#ref",
		"git@github.com:example/repo.git",
		"ssh://git@github.com/example/repo.git",
		"ssh://git@ssh.github.com:443/example/repo.git",
	} {
		if got := githubRepositoryURL(remote); got != want {
			t.Errorf("%q => %q, want %q", remote, got, want)
		}
	}
	for _, remote := range []string{
		"/home/example/repo",
		"https://github.com.example.org/example/repo",
		"https://github.com@other.example/example/repo",
		"https://github.com/example/repo/issues",
		"https://github.com/example/..",
		"https://github.com/example/%2E%2E",
		"git@other.example:example/repo.git",
	} {
		if got := githubRepositoryURL(remote); got != "" {
			t.Errorf("%q unexpectedly accepted as %q", remote, got)
		}
	}
	if got := githubRepositoryURL("git@github-work:example/repo.git", "github-work"); got != want {
		t.Errorf("configured GitHub SSH alias => %q, want %q", got, want)
	}
	if got := githubRepositoryURL("git@github-work:example/repo.git"); got != "" {
		t.Errorf("unconfigured SSH alias unexpectedly accepted as %q", got)
	}
	if validGitHubURL("https://user:fixture@github.com/example/repo") || validGitHubURL(want+"?token=fixture") {
		t.Fatal("snapshot validation accepted a noncanonical GitHub URL")
	}
}
