import { createHmac, randomBytes } from "node:crypto";

// The laptop workspace is public and any registered account can open the VPS workspace, so raw
// data of either must not leave the gateway. This removes local paths and masks every checkout that is not confirmed to belong to a publicly named owner.
const PUBLIC_OWNERS = ["alisafari-it"];
// Names missing from the latest snapshot have no position to number them by. A keyed hash gives
// them the same label in every response; the random key stops visitors from testing guesses.
const labelKey = randomBytes(32);
const historicalLabel = (name) =>
  "Private checkout " +
  createHmac("sha256", labelKey).update(String(name)).digest("hex").slice(0, 8);

const isPublic = (repo) => {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/[A-Za-z0-9._-]+$/.exec(
    repo?.github_url ?? "",
  );
  return Boolean(match) && PUBLIC_OWNERS.includes(match[1].toLowerCase());
};
const list = (value) => (Array.isArray(value) ? value : []);

const literal = (value) => value.replace(/[\\^$*+?()[\]{}|/]/g, "\\$&").replaceAll(".", "\\.");
// Matches a private name in prose, whatever separators or letter case the writer used.
const privateSource = (name) => {
  const words = name.split(/[-_.\s]+/).filter(Boolean);
  const source = words.length
    ? words.map(literal).join("[-_.\\s]*")
    : literal(name);
  return `(?<![\\p{L}\\p{N}])${source}(?![\\p{L}\\p{N}])`;
};
const publicSource = (name) =>
  `(?<![\\p{L}\\p{N}_-])${literal(name)}(?![\\p{L}\\p{N}_-])`;

// One pass over the original text: labels are never rewritten, and a public name that contains a
// private one stays whole. Longer names win; on a tie the private name does.
const proseCleaner = (labels, visible) => {
  const terms = [
    ...[...labels].map(([name, label]) => [name, label, privateSource(name)]),
    ...[...visible].map((name) => [name, null, publicSource(name)]),
  ]
    .filter(([name]) => name)
    .sort(([a], [b]) => b.length - a.length);
  if (!terms.length) return (text) => String(text ?? "");
  const pattern = new RegExp(
    terms.map(([, , source]) => `(${source})`).join("|"),
    "giu",
  );
  return (text) =>
    String(text ?? "").replace(pattern, (match, ...groups) => {
      const index = groups.findIndex((group) => group !== undefined);
      return terms[index][1] ?? match;
    });
};

/**
 * Redacts one workspace API response. `snapshot` is the raw latest snapshot: it alone knows who owns
 * a checkout. Without it, every name is masked.
 */
export function redactWorkspace(body, snapshot, rootLabel = "Laptop workspace") {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const latest = list(snapshot?.repositories);
  const visible = new Set(latest.filter(isPublic).map((repo) => repo.name));
  // Labels follow the snapshot order, so a checkout has the same label in every response.
  const labels = new Map();
  const nameOf = (name) => {
    if (visible.has(name)) return name;
    if (!labels.has(name)) labels.set(name, historicalLabel(name));
    return labels.get(name);
  };
  for (const { name } of latest)
    if (!visible.has(name) && !labels.has(name))
      labels.set(name, `Private checkout ${labels.size + 1}`);

  const groups = new Map();
  const redactRepository = (repo) => {
    const { path: _path, worktree_group: group, ...rest } = repo;
    const result = { ...rest, name: nameOf(repo.name) };
    if (group) {
      // The original value is a hash of a local path.
      if (!groups.has(group)) groups.set(group, `group-${groups.size + 1}`);
      result.worktree_group = groups.get(group);
    }
    // Imported diagnostics are free text and may quote a path.
    for (const field of ["error", "latest_error"])
      if (result[field]) result[field] = "Scan failed";
    if (!isPublic(repo)) delete result.github_url;
    if (!visible.has(repo.name)) {
      if ("branch" in result) result.branch = "";
    }
    return result;
  };
  const baseName = (source) => String(source).split(/[\\/]/).pop();

  const result = { ...body };
  if ("root" in result) result.root = rootLabel;
  if (Array.isArray(result.repositories))
    result.repositories = result.repositories.map(redactRepository);
  if (Array.isArray(result.sources))
    result.sources = result.sources.map(baseName);
  if (result.summary && typeof result.summary === "object") {
    const summary = { ...result.summary };
    summary.evidence = list(summary.evidence).map(redactRepository);
    summary.sources = list(summary.sources).map(baseName);
    const clean = proseCleaner(labels, visible);
    summary.headline = clean(summary.headline);
    summary.findings = list(summary.findings).map((finding) => ({
      ...finding,
      text: clean(finding.text),
    }));
    result.summary = summary;
  }
  return result;
}
