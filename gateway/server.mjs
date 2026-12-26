import http from "node:http";
import { isIP } from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { createNodeAuth } from "@asafarim/auth-runtime/node";
import { createRedisStore } from "@asafarim/auth-runtime/stores/redis";
import Redis from "ioredis";
import { createHmac } from "node:crypto";
import { AccessStore, AccessError, identityProfile } from "./access.mjs";
import { accessPage, formBody } from "./access-pages.mjs";
import { page, themeAsset } from "./page.mjs";
import { redactWorkspace } from "./redact.mjs";
import { SmtpClient } from "./smtp.ts";

const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ],
  );

export function signedInDashboard(html) {
  return html.replace(
    '<html lang="en">',
    '<html lang="en" data-observatory-session="signed-in">',
  );
}

const MAX_JSON_BYTES = 16 * 1024 * 1024;
async function readBody(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) throw new Error("Private API response too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Unreadable or missing snapshots return null, which makes the redaction mask every name.
async function latestSnapshot(target) {
  try {
    const response = await fetch(new URL("/api/snapshot", target), {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

export function createGateway({
  auth,
  origin,
  upstream = "http://127.0.0.1:8085",
  access,
  profile = identityProfile,
  vpsEnabled = false,
}) {
  const expected = new URL(origin);
  const primary = new URL(upstream);
  if (primary.origin !== "http://127.0.0.1:8085")
    throw new Error("Invalid private API origin");
  const send = (res, status, body, type = "text/html; charset=utf-8") => {
    res.writeHead(status, {
      "content-type": type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(body);
  };
  return http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.url === "/healthz" && req.method === "GET")
      return send(
        res,
        200,
        JSON.stringify({
          status: "ok",
          version: "0.3.4",
          gateway_version: "0.3.4",
          revision: process.env.OBSERVATORY_BUILD_REVISION ?? "unknown",
        }),
        "application/json",
      );
    if (
      req.headers.host !== expected.host ||
      !req.url?.startsWith("/") ||
      req.url.startsWith("//") ||
      req.url.length > 4096
    )
      return send(res, 400, "Invalid request.", "text/plain");
    const pathname = new URL(req.url, origin).pathname;
    if (!["GET", "HEAD", "POST"].includes(req.method))
      return send(res, 405, "Method not allowed.", "text/plain");
    if (
      req.method === "POST" &&
      pathname !== "/auth/backchannel-logout" &&
      req.headers.origin !== origin
    )
      return send(res, 403, "Origin check failed.", "text/plain");
    const publicAsset = themeAsset(pathname);
    if (publicAsset && ["GET", "HEAD"].includes(req.method))
      return send(
        res,
        200,
        req.method === "HEAD" ? "" : publicAsset.body,
        publicAsset.type,
      );
    try {
      if (await auth.handle(req, res)) return;
      if (pathname === "/login") {
        if (req.method !== "GET")
          return send(res, 405, "Method not allowed.", "text/plain");
        return send(
          res,
          200,
          page(
            "Sign in to Observatory",
            `<p>Ali Safari’s laptop workspace is public: <a href="/">open the dashboard</a> without an account. Sign in with an active ASafariM account to also view the VPS workspace. Every active account has viewer access. Admin tools require approval.</p><a href="${escape(auth.startUrl({ returnTo: "/" }))}">Sign in with ASafariM</a>`,
          ),
        );
      }
      const requestUrl = new URL(req.url, origin);
      const workspaces = requestUrl.searchParams.getAll("workspace");
      const workspace = workspaces[0] ?? "local";
      const api = pathname.startsWith("/api/");
      const vpsRequest = api && workspace === "vps";
      const snapshotImport = pathname === "/api/workspace/import";
      if (
        snapshotImport &&
        (req.method !== "POST" || workspace !== "local" || workspaces.length > 1)
      )
        return send(
          res,
          404,
          JSON.stringify({ error: { message: "Unknown endpoint." } }),
          "application/json",
        );
      // The dashboard and the local workspace are public and read-only. Account pages, every
      // action and the VPS workspace still need a signed-in, active ASafariM account.
      const publicRead =
        ["GET", "HEAD"].includes(req.method) &&
        pathname !== "/account" &&
        !pathname.startsWith("/access") &&
        (!api || (workspaces.length <= 1 && workspace === "local"));
      let session = null;
      try {
        session = await auth.require(req);
      } catch (error) {
        if (!publicRead) {
          if (error?.status === 401) {
            if (api || pathname === "/auth/context")
              return send(
                res,
                401,
                JSON.stringify({
                  error: {
                    code: "sign_in_required",
                    message: vpsRequest
                      ? "Sign in with an active ASafariM account to view the VPS workspace."
                      : "Sign in to continue.",
                  },
                }),
                "application/json",
              );
            res.writeHead(303, { location: "/login" });
            res.end();
            return;
          }
          if (error?.status === 403)
            return send(
              res,
              403,
              page(
                "Access is restricted.",
                "<p>Your account does not have access to this private workspace.</p>",
              ),
            );
          return send(
            res,
            503,
            page(
              "Sign-in service unavailable.",
              "<p>Access could not be verified. Try again shortly.</p>",
            ),
          );
        }
        // A public read continues anonymously, even while the identity service is unavailable.
      }
      if (
        api &&
        (workspaces.length > 1 ||
          !["local", ...(vpsEnabled ? ["vps"] : [])].includes(workspace))
      ) {
        return send(
          res,
          400,
          JSON.stringify({ error: { message: "Unknown workspace." } }),
          "application/json",
        );
      }
      const target = vpsRequest ? new URL("http://127.0.0.1:8086") : primary;
      requestUrl.searchParams.delete("workspace");
      if (!session && pathname === "/auth/context")
        return send(
          res,
          200,
          JSON.stringify({
            authenticated: false,
            role: "anonymous",
            canReview: false,
            onboarded: true,
            request: null,
            csrf: "",
            workspaces: [{ id: "local", label: "Laptop workspace" }],
          }),
          "application/json",
        );
      const subject = session?.view?.identityKey.sub;
      let context;
      let active = false;
      // The account is checked live with the identity service for the VPS workspace and for every
      // access-management or privileged action. It refuses an account deactivated in the
      // ASafariM admin panel, so a deactivation applies on the next request.
      if (
        session &&
        (vpsRequest ||
          pathname === "/auth/context" ||
          (access &&
            (pathname === "/account" ||
              pathname.startsWith("/access") ||
              req.method === "POST")))
      ) {
        let info;
        try {
          info = await profile(session);
          active = true;
        } catch (error) {
          if (vpsRequest)
            return send(
              res,
              error?.status === 401 || error?.status === 403 ? 403 : 503,
              JSON.stringify({
                error: {
                  code: "active_account_required",
                  message:
                    error?.status === 401 || error?.status === 403
                      ? "The VPS workspace is available to active ASafariM accounts only."
                      : "Your account could not be verified. Try again shortly.",
                },
              }),
              "application/json",
            );
          if (pathname !== "/auth/context") throw error;
        }
        if (access) {
          if (info) access.profile(subject, info.email);
          context = access.context(subject, info?.reviewer ?? false);
          // An unverified account browses the public workspace only, whatever its stored role.
          if (!info) context.role = "viewer";
        }
      }
      if (pathname === "/auth/context")
        return send(
          res,
          200,
          JSON.stringify({
            authenticated: true,
            active,
            workspaces: [
              { id: "local", label: "Laptop workspace" },
              ...(vpsEnabled && active
                ? [{ id: "vps", label: "VPS workspace" }]
                : []),
            ],
            csrf: session.csrf,
            ...context,
          }),
          "application/json",
        );
      if (pathname.startsWith("/access") && access) {
        if (req.method === "POST") {
          const form = await formBody(req);
          auth.runtime.verifyCsrf(session, form.get("csrf"));
          if (pathname === "/access/continue") access.onboard(subject);
          else if (pathname === "/access/request") {
            if (context.role === "admin")
              throw new AccessError(409, "You already have admin access.");
            access.request(subject, form.get("reason"));
          } else {
            if (!context.canReview)
              throw new AccessError(
                403,
                "Only ASafariM administrators can review role requests.",
              );
            if (pathname === "/access/review")
              access.decide(
                subject,
                form.get("id"),
                form.get("decision"),
                form.get("reason"),
              );
            else if (pathname === "/access/retry") access.retry(form.get("id"));
            else throw new AccessError(404, "Page not found.");
          }
          res.writeHead(303, { location: "/access" });
          res.end();
          return;
        }
        if (pathname !== "/access" || req.method !== "GET")
          throw new AccessError(404, "Page not found.");
        return send(
          res,
          200,
          page(
            "Your Observatory access",
            accessPage(
              context,
              session.csrf,
              context.canReview ? access.list() : [],
            ),
          ),
        );
      }
      if (pathname === "/account")
        return send(
          res,
          200,
          page(
            "Your ASafariM session",
            `<p>You are signed in to Observatory.</p><a href="/">Back to dashboard</a> <a href="/access">Your role and requests</a><form action="/auth/logout" method="post"><input type="hidden" name="csrf" value="${escape(session.csrf)}"><button>Sign out of Observatory</button></form><form action="/auth/logout/everywhere" method="post"><input type="hidden" name="csrf" value="${escape(session.csrf)}"><button>Sign out everywhere</button></form>`,
          ),
        );
      if (req.method === "POST") {
        if (!access || context.role !== "admin")
          throw new AccessError(
            403,
            "Observatory admin access is required for this action.",
          );
        auth.runtime.verifyCsrf(session, req.headers["x-csrf-token"]);
        if (pathname === "/api/refresh")
          return send(
            res,
            200,
            JSON.stringify({ refreshed: true }),
            "application/json",
          );
        if (pathname !== "/api/summary" && !snapshotImport)
          throw new AccessError(404, "Action not found.");
      }
      const signedInHome =
        Boolean(session) && pathname === "/" && req.method === "GET";
      const headers = { ...req.headers, host: target.host };
      if (signedInHome) {
        // Always start from the full, uncompressed document before adding the first-paint hint.
        for (const name of [
          "accept-encoding",
          "if-modified-since",
          "if-none-match",
          "range",
          "if-range",
        ])
          delete headers[name];
      }
      for (const name of [
        "cookie",
        "authorization",
        "connection",
        "proxy-authorization",
        "transfer-encoding",
        "upgrade",
        "x-observatory-import",
        // Responses are read and redacted here, so they must arrive whole and uncompressed.
        "accept-encoding",
        "range",
        "if-range",
      ])
        delete headers[name];
      if (snapshotImport) headers["x-observatory-import"] = "approved";
      const proxy = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: requestUrl.pathname + requestUrl.search,
          method: req.method,
          headers,
          timeout: 70000,
        },
        (response) => {
          if (
            signedInHome &&
            response.statusCode === 200 &&
            response.headers["content-type"]?.startsWith("text/html")
          ) {
            let html = "";
            response.setEncoding("utf8");
            response.on("data", (chunk) => {
              html += chunk;
              if (html.length > 1024 * 1024)
                response.destroy(new Error("Dashboard document too large"));
            });
            response.on("error", () => {
              if (!res.headersSent)
                send(res, 502, "Dashboard unavailable.", "text/plain");
            });
            response.on("end", () => send(res, 200, signedInDashboard(html)));
            return;
          }
          const safe = { ...response.headers };
          delete safe["set-cookie"];
          delete safe.connection;
          // Decided by response type, not URL: an encoded path must not bypass the redaction.
          if (
            response.headers["content-type"]?.startsWith("application/json")
          ) {
            delete safe["content-length"];
            delete safe["transfer-encoding"];
            (async () => {
              const text = await readBody(response);
              if (req.method === "HEAD") {
                res.writeHead(response.statusCode ?? 502, safe);
                return res.end();
              }
              const body = JSON.parse(text);
              // Only a snapshot has owners, so the other documents need the latest one as well.
              let snapshot = null;
              if (body?.scanned_at) snapshot = body;
              else if (body?.repositories || body?.summary) {
                const latest = await latestSnapshot(target);
                // An import may have switched the workspace meanwhile; then mask every name.
                if (body.root && latest?.root === body.root) snapshot = latest;
              }
              const redacted = redactWorkspace(
                body,
                snapshot,
                vpsRequest ? "VPS workspace" : "Laptop workspace",
              );
              res.writeHead(response.statusCode ?? 502, safe);
              res.end(JSON.stringify(redacted));
            })().catch(() => {
              if (!res.headersSent)
                send(res, 502, "Private API unavailable.", "text/plain");
              else res.destroy();
            });
            return;
          }
          res.writeHead(response.statusCode ?? 502, safe);
          response.pipe(res);
        },
      );
      proxy.on("timeout", () => proxy.destroy());
      proxy.on("error", () => {
        if (!res.headersSent)
          send(res, 502, "Private API unavailable.", "text/plain");
        else res.destroy();
      });
      req.on("aborted", () => proxy.destroy());
      res.on("close", () => {
        if (!res.writableEnded) proxy.destroy();
      });
      req.pipe(proxy);
    } catch (error) {
      if (!res.headersSent)
        send(
          res,
          error instanceof AccessError
            ? error.status
            : error?.status === 403
              ? 403
              : 503,
          page(
            "Action could not be completed",
            `<p>${escape(error instanceof AccessError ? error.message : "Your session or the identity service could not be verified. Try again.")}</p><a href="/access">Back to access settings</a>`,
          ),
        );
      else res.destroy();
    }
  });
}

export function authOptions(env, redis, store) {
  const origin = env.OBSERVATORY_ORIGIN;
  const issuer = env.OBSERVATORY_ISSUER;
  if (
    !origin ||
    new URL(origin).origin !== origin ||
    !origin.startsWith("https://")
  )
    throw new Error("Configure an exact HTTPS origin");
  if (issuer !== "https://id.asafarim.site")
    throw new Error("Invalid identity issuer");
  return {
    origin,
    issuer,
    scope: ["openid", "email", "profile", "roles", "offline_access"],
    intents: { signin: {}, register: { screen_hint: "register" } },
    clientId: env.OBSERVATORY_CLIENT_ID ?? "observatory",
    store,
    flows: store,
    idTokenSigningAlg: "ES256",
    postLogoutRedirectUri: origin + "/",
    bounds: {
      absoluteMs: 12 * 60 * 60 * 1000,
      idleMs: 30 * 60 * 1000,
      freshMs: 5 * 60 * 1000,
      revalidateMs: 60 * 1000,
    },
    hooks: { authorize: async (session) => session.identityKey.iss === issuer },
    requester: (request) => {
      const address = request.headers.get("x-observatory-client-ip") ?? "";
      return isIP(address) ? address : "unknown-proxy";
    },
    deps: {
      budget: async (name, key) => {
        const maximum =
          name === "start-global" ? 60 : name === "start" ? 20 : 100;
        const digest = createHmac("sha256", env.OBSERVATORY_SESSION_SECRET)
          .update(String(key))
          .digest("hex");
        const count = await redis.eval(
          "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],600) end; return n",
          1,
          "observatory:budget:" + name + ":" + digest,
        );
        return Number(count) <= maximum;
      },
    },
  };
}

async function main() {
  if (
    !process.env.OBSERVATORY_REDIS_URL?.startsWith("redis://") ||
    !process.env.OBSERVATORY_SESSION_SECRET ||
    process.env.OBSERVATORY_SESSION_SECRET.length < 32
  )
    throw new Error("Configure Redis and a strong session secret");
  const redis = new Redis(process.env.OBSERVATORY_REDIS_URL, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 5000,
  });
  await redis.connect();
  await redis.ping();
  const store = createRedisStore({
    redis,
    secret: process.env.OBSERVATORY_SESSION_SECRET,
    prefix: "observatory:auth",
  });
  const auth = createNodeAuth(authOptions(process.env, redis, store));
  const access = new AccessStore("/data/access/access.sqlite");
  const mailer = new SmtpClient({
    host: process.env.OBSERVATORY_SMTP_HOST,
    port: Number(process.env.OBSERVATORY_SMTP_PORT ?? 465),
    security: process.env.OBSERVATORY_SMTP_SECURITY ?? "tls",
    user: process.env.OBSERVATORY_SMTP_USER,
    password: process.env.OBSERVATORY_SMTP_PASSWORD,
    heloName: new URL(process.env.OBSERVATORY_ORIGIN).hostname,
    timeoutMs: 10000,
  });
  if (
    !process.env.OBSERVATORY_SMTP_HOST ||
    !process.env.OBSERVATORY_SMTP_FROM ||
    !["tls", "starttls"].includes(
      process.env.OBSERVATORY_SMTP_SECURITY ?? "tls",
    )
  )
    throw new Error("Configure secure notification delivery");
  let delivering = false;
  const deliver = async () => {
    if (delivering) return;
    delivering = true;
    try {
      await access.deliver((item) =>
        mailer.send({
          from: process.env.OBSERVATORY_SMTP_FROM,
          to: [item.recipient],
          subject: "Your Observatory admin access request was declined",
          text: `Your request for Observatory admin access was declined by an ASafariM administrator.\n\nReason: ${item.reason}\n\nYou still have viewer access. You can review your request at ${process.env.OBSERVATORY_ORIGIN}/access\n`,
        }),
      );
    } catch {
      console.error("Notification queue unavailable");
    } finally {
      delivering = false;
    }
  };
  const deliveryTimer = setInterval(() => void deliver(), 30000);
  deliveryTimer.unref();
  void deliver();
  const server = createGateway({
    auth,
    origin: process.env.OBSERVATORY_ORIGIN,
    access,
    vpsEnabled: process.env.OBSERVATORY_VPS_WORKSPACE === "true",
  });
  server.requestTimeout = 75000;
  server.headersTimeout = 10000;
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const commands = [process.argv.slice(2)];
  if (process.env.OBSERVATORY_VPS_WORKSPACE === "true")
    commands.push([
      ...process.argv.slice(2),
      "-addr",
      "127.0.0.1:8086",
      "-root",
      "/var/repos",
      "-history",
      "/data/vps-history",
    ]);
  const children = commands.map((args) =>
    spawn(resolve(root, "bin/observatory-api"), args, {
      cwd: root,
      stdio: "inherit",
      env: process.env,
    }),
  );
  for (const child of children) {
    child.on("error", () => {
      for (const running of children) running.kill("SIGTERM");
      console.error("Private API failed to start");
      process.exit(1);
    });
    child.on("exit", (code) => {
      server.close();
      redis.disconnect();
      for (const running of children)
        if (running !== child) running.kill("SIGTERM");
      process.exit(code ?? 1);
    });
  }
  server.listen(8080, "0.0.0.0", () =>
    console.log(
      "Observatory authenticated gateway 0.3.4 listening on port 8080",
    ),
  );
  const stop = () => {
    server.close();
    for (const child of children) child.kill("SIGTERM");
    setTimeout(() => process.exit(1), 6000).unref();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().catch(() => {
    console.error(
      "Authenticated gateway startup failed. Check runtime configuration and Redis.",
    );
    process.exit(1);
  });
