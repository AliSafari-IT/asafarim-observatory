import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { redactWorkspace } from "./redact.mjs";
import { createGateway } from "./server.mjs";

const root = "/home/example/secret-disk/repos";
const repo = (name, extra = {}) => ({
  name,
  path: `${root}/${name}`,
  branch: "main",
  detached: false,
  changed_files: 0,
  ...extra,
});
const snapshot = {
  schema_version: 1,
  root,
  scanned_at: "2026-11-08T16:00:00Z",
  repositories: [
    repo("open-tool", {
      github_url: "https://github.com/AliSafari-IT/open-tool",
      worktree_group: "hash-of-a-path",
    }),
    repo("client-app", {
      github_url: "https://github.com/ExampleEmployer/client-app",
      branch: "feature/confidential",
    }),
    repo("client-broken", { branch: "", error: `open ${root}/client-broken/.git: denied` }),
    // An owner that only starts with the public one must stay masked.
    repo("client-lookalike", {
      github_url: "https://github.com/AliSafari-IT-Client/client-lookalike",
    }),
  ],
};
const analysis = {
  schema_version: 1,
  root,
  snapshot_count: 2,
  sources: [`${root}/history/snapshot-1.json`],
  repositories: [
    ...["client-app", "client-removed", "open-tool"].map((name) => ({
      name,
      status: "clean",
      observations: 2,
    })),
  ],
};
const summary = {
  root,
  configured: true,
  summary: {
    headline: "Client App and open-tool are clean",
    findings: [
      { text: "client-app, client_removed: no changes.", evidence_ids: ["R001"] },
    ],
    evidence: analysis.repositories.map((item, index) => ({
      id: `R00${index + 1}`,
      ...item,
    })),
    sources: ["snapshot-1.json"],
  },
};
const leaks = /secret-disk|ExampleEmployer|client|confidential|hash-of/i;

test("paths, foreign owners and unconfirmed checkouts are masked; public checkouts stay", () => {
  const result = redactWorkspace(snapshot, snapshot);
  assert.doesNotMatch(JSON.stringify(result), leaks);
  assert.deepEqual(
    result.repositories.map((item) => item.name),
    ["open-tool", "Private checkout 1", "Private checkout 2", "Private checkout 3"],
  );
  assert.equal(
    result.repositories[0].github_url,
    "https://github.com/AliSafari-IT/open-tool",
  );
  assert.equal(result.repositories[2].error, "Scan failed");
  assert.equal(snapshot.repositories[1].name, "client-app", "input is untouched");
});

test("analysis and summary use the same labels, also for checkouts of older snapshots", () => {
  const report = redactWorkspace(analysis, snapshot);
  assert.doesNotMatch(JSON.stringify(report), leaks);
  const names = report.repositories.map((item) => item.name);
  assert.equal(names[0], "Private checkout 1");
  assert.match(names[1], /^Private checkout [0-9a-f]{8}$/);
  assert.equal(names[2], "open-tool");
  assert.deepEqual(report.sources, ["snapshot-1.json"]);
  const ai = redactWorkspace(summary, snapshot);
  assert.doesNotMatch(JSON.stringify(ai), leaks);
  assert.equal(
    ai.summary.headline,
    "Private checkout 1 and open-tool are clean",
  );
  assert.equal(ai.root, report.root);
  assert.deepEqual(ai.summary.evidence.map((item) => item.name), names);
  assert.equal(
    ai.summary.findings[0].text,
    `Private checkout 1, ${names[1]}: no changes.`,
  );
  const alone = { root, repositories: [analysis.repositories[1]] };
  assert.equal(redactWorkspace(alone, snapshot).repositories[0].name, names[1]);
  const failed = {
    root,
    repositories: [{ name: "client-app", latest_error: `open ${root}: denied` }],
  };
  assert.equal(
    redactWorkspace(failed, snapshot).repositories[0].latest_error,
    "Scan failed",
  );
});

test("summary text keeps labels and public names whole", () => {
  const latest = {
    root,
    repositories: [
      repo("client-app"),
      repo("checkout"),
      repo("tool"),
      repo("---"),
      snapshot.repositories[0],
    ],
  };
  const clean = (headline) =>
    redactWorkspace({ root, summary: { headline } }, latest).summary.headline;
  assert.equal(
    clean("client-app, checkout, TOOL, --- and open-tool."),
    "Private checkout 1, Private checkout 2, Private checkout 3, Private checkout 4 and open-tool.",
  );
});

test("without a readable snapshot every name is masked", () => {
  const report = redactWorkspace(analysis, null);
  assert.doesNotMatch(JSON.stringify(report), /open-tool|client/);
});

test("no request form, account or outage exposes raw workspace data", async () => {
  let snapshotStatus = 200;
  let current = snapshot;
  const upstream = http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const status = path === "/api/snapshot" ? snapshotStatus : 200;
    const data = { "/api/snapshot": current, "/api/analysis": analysis, "/api/summary": summary }[path];
    const body = JSON.stringify(status === 200 ? data : { error: { code: "x" } });
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(body),
    });
    res.end(req.method === "HEAD" ? "" : body);
  });
  await new Promise((resolve) => upstream.listen(8085, "127.0.0.1", resolve));
  const vps = http.createServer((req, res) => upstream.emit("request", req, res));
  await new Promise((resolve) => vps.listen(8086, "127.0.0.1", resolve));
  let signedIn = false;
  const gateway = createGateway({
    origin: "https://observatory.example.test",
    vpsEnabled: true,
    profile: async () => ({ email: "member@example.test", reviewer: true }),
    auth: {
      handle: async () => false,
      startUrl: () => "/auth/start",
      require: async () => {
        if (signedIn)
          return { view: { identityKey: { sub: "member" } }, csrf: "csrf" };
        throw Object.assign(new Error("fixture"), { status: 401 });
      },
    },
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const get = (path, method = "GET") =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          port: gateway.address().port,
          host: "127.0.0.1",
          path,
          method,
          headers: {
            host: "observatory.example.test",
            "accept-encoding": "gzip",
            range: "bytes=0-20",
          },
        },
        (res) => {
          let text = "";
          res.on("data", (chunk) => (text += chunk));
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
        },
      );
      req.on("error", reject);
      req.end();
    });
  try {
    for (signedIn of [false, true])
      for (const path of [
        "/api/snapshot",
        "/api/snapshot?workspace=local",
        "/%61pi/snapshot",
        "/api/%73napshot",
        "/%61pi/snapshot?workspace=vps",
        "/api/analysis",
        "/api/summary",
        "/%61pi/summary",
      ]) {
        const response = await get(path);
        assert.equal(response.status, 200, path);
        assert.match(response.text, /open-tool/, path);
        assert.doesNotMatch(response.text, leaks, path);
      }
    for (const name of ["snapshot", "analysis", "summary"]) {
      const response = await get(`/api/${name}?workspace=vps`);
      assert.equal(response.status, 200, name);
      assert.equal(JSON.parse(response.text).root, "VPS workspace");
      assert.match(response.text, /open-tool/, name);
      assert.doesNotMatch(response.text, leaks, name);
    }
    const head = await get("/api/snapshot", "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.headers["content-length"], undefined);
    // The workspace switched to one where the same name is public.
    current = {
      ...snapshot,
      root: "/home/example/other",
      repositories: [
        repo("client-app", {
          github_url: "https://github.com/AliSafari-IT/client-app",
        }),
      ],
    };
    for (const path of ["/api/analysis", "/api/summary"])
      assert.doesNotMatch((await get(path)).text, leaks, path);
    current = snapshot;
    snapshotStatus = 500;
    for (const path of [
      "/api/analysis",
      "/api/summary",
      "/api/analysis?workspace=vps",
      "/api/summary?workspace=vps",
    ])
      assert.doesNotMatch((await get(path)).text, leaks, path);
    assert.equal((await get("/api/snapshot")).status, 500);
  } finally {
    await new Promise((resolve) => gateway.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
    await new Promise((resolve) => vps.close(resolve));
  }
});
