// The laptop workspace is public, so its raw data must not leave the gateway. This removes local
// paths and masks every checkout that is not confirmed to belong to a publicly named owner.
const PUBLIC_OWNERS = ["alisafari-it"];
const ROOT_LABEL = "Laptop workspace";

const isPublic = (repo) => {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/[A-Za-z0-9._-]+$/.exec(
    repo?.github_url ?? "",
  );
  return Boolean(match) && PUBLIC_OWNERS.includes(match[1].toLowerCase());
};
const list = (value) => (Array.isArray(value) ? value : []);

// Matches a name in prose, whatever separators or letter case the writer used.
const namePattern = (name) => {
  const words = name.split(/[-_.\s]+/).filter(Boolean);
  if (!words.length) return null;
  const source = words
    .map((word) => word.replace(/[\\^$*+?()[\]{}|/]/g, "\\$&"))
    .join("[-_.\\s]*");
  return new RegExp(`(?<![\\p{L}\\p{N}])${source}(?![\\p{L}\\p{N}])`, "giu");
};

/**
 * Redacts one laptop API response. `snapshot` is the raw latest snapshot: it alone knows who owns
 * a checkout. Without it, every name is masked.
 */
export function redactWorkspace(body, snapshot) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const latest = list(snapshot?.repositories);
  const visible = new Set(latest.filter(isPublic).map((repo) => repo.name));
  // Labels follow the snapshot order, so a checkout has the same label in every response.
  const labels = new Map();
  const nameOf = (name) => {
    if (visible.has(name)) return name;
    if (!labels.has(name))
      labels.set(name, `Private checkout ${labels.size + 1}`);
    return labels.get(name);
  };
  for (const repo of latest) nameOf(repo.name);

  const groups = new Map();
  const redactRepository = (repo) => {
    const { path: _path, worktree_group: group, ...rest } = repo;
    const result = { ...rest, name: nameOf(repo.name) };
    if (group) {
      // The original value is a hash of a local path.
      if (!groups.has(group)) groups.set(group, `group-${groups.size + 1}`);
      result.worktree_group = groups.get(group);
    }
    if (!visible.has(repo.name)) {
      delete result.github_url;
      if ("branch" in result) result.branch = "";
    }
    return result;
  };
  const baseName = (source) => String(source).split(/[\\/]/).pop();

  const result = { ...body };
  if ("root" in result) result.root = ROOT_LABEL;
  if (Array.isArray(result.repositories))
    result.repositories = result.repositories.map(redactRepository);
  if (Array.isArray(result.sources))
    result.sources = result.sources.map(baseName);
  if (result.summary && typeof result.summary === "object") {
    const summary = { ...result.summary };
    summary.evidence = list(summary.evidence).map(redactRepository);
    summary.sources = list(summary.sources).map(baseName);
    const patterns = [...labels]
      .sort(([a], [b]) => b.length - a.length)
      .map(([name, label]) => [namePattern(String(name)), label])
      .filter(([pattern]) => pattern);
    const clean = (text) =>
      patterns.reduce(
        (value, [pattern, label]) => value.replace(pattern, label),
        String(text ?? ""),
      );
    summary.headline = clean(summary.headline);
    summary.findings = list(summary.findings).map((finding) => ({
      ...finding,
      text: clean(finding.text),
    }));
    result.summary = summary;
  }
  return result;
}
