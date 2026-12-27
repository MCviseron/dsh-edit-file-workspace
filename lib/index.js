// src/routes.ts
import { spawn } from "node:child_process";
import { existsSync as existsSync2, rmSync as rmSync2 } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, join as join2 } from "node:path";

// src/loopback.ts
function isIPv4Loopback(value) {
  const parts = value.split(".");
  return parts.length === 4 && parts[0] === "127" && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}
function isLoopbackAddress(address) {
  if (address === void 0) return false;
  const normalized = address.toLowerCase();
  if (normalized === "::1") return true;
  if (normalized.startsWith("::ffff:")) return isIPv4Loopback(normalized.slice("::ffff:".length));
  return isIPv4Loopback(normalized);
}
function isLoopbackHostname(hostname) {
  if (hostname === "localhost" || hostname === "[::1]") return true;
  return isIPv4Loopback(hostname);
}
function isLoopbackRequest(request) {
  if (!isLoopbackAddress(request.socket.remoteAddress)) return false;
  const host = request.headers.host;
  if (typeof host !== "string") return false;
  let hostUrl;
  try {
    hostUrl = new URL("http://" + host);
  } catch {
    return false;
  }
  if (!isLoopbackHostname(hostUrl.hostname)) return false;
  if (request.headers["sec-fetch-site"] === "cross-site") return false;
  const origin = request.headers.origin;
  if (origin === void 0) return true;
  try {
    return new URL(origin).host === hostUrl.host;
  } catch {
    return false;
  }
}

// src/move.ts
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

// src/persistence.ts
function hasStringId(value) {
  return typeof value === "object" && value !== null && typeof value.id === "string";
}
function headerOf(value) {
  if (hasStringId(value)) return value;
  if (typeof value === "object" && value !== null) {
    const inner = value.header;
    if (hasStringId(inner)) return inner;
  }
  return void 0;
}
async function listHeaders(persistence) {
  const snapshots = await persistence.list();
  const headers = [];
  for (const snapshot of snapshots) {
    const header = headerOf(snapshot);
    if (header !== void 0) headers.push(header);
  }
  return headers;
}
function snapshotLocation(value) {
  if (typeof value !== "object" || value === null) return void 0;
  const location = value.location;
  if (typeof location !== "object" || location === null) return void 0;
  const path = location.path;
  return typeof path === "string" && path !== "" ? path : void 0;
}
function locateLogPath(persistence, header, hint) {
  if (hint !== void 0 && hint !== "") return hint;
  if (typeof persistence.locate !== "function") {
    throw new Error("\u5F53\u524D\u4F1A\u8BDD\u5B58\u50A8\u540E\u7AEF\u4E0D\u652F\u6301\u5B9A\u4F4D\u65E5\u5FD7\u6587\u4EF6\uFF0C\u65E0\u6CD5\u79FB\u52A8\u8BE5\u4F1A\u8BDD");
  }
  const location = persistence.locate(header);
  const path = typeof location?.path === "string" ? location.path : "";
  if (path === "") throw new Error("\u5F53\u524D\u4F1A\u8BDD\u5B58\u50A8\u540E\u7AEF\u672A\u80FD\u7ED9\u51FA\u65E5\u5FD7\u8DEF\u5F84\uFF0C\u65E0\u6CD5\u79FB\u52A8\u8BE5\u4F1A\u8BDD");
  return path;
}
async function findSnapshot(persistence, sessionId) {
  if (typeof persistence.stat === "function") {
    let statted;
    try {
      statted = await persistence.stat(sessionId);
    } catch {
      statted = void 0;
    }
    const header = headerOf(statted);
    if (header !== void 0) return { header, location: snapshotLocation(statted) };
  }
  for (const snapshot of await persistence.list()) {
    const header = headerOf(snapshot);
    if (header !== void 0 && header.id === sessionId) return { header, location: snapshotLocation(snapshot) };
  }
  return void 0;
}

// src/move.ts
var ZSTD_MAGIC = 4247762216;
var LF = 10;
function firstFrameEnd(buf) {
  if (buf.length < 4 || buf.readUInt32LE(0) !== ZSTD_MAGIC) throw new Error("\u4F1A\u8BDD\u65E5\u5FD7\u4E0D\u662F zstd \u683C\u5F0F");
  let offset = 4;
  const descriptor = buf.readUInt8(offset++);
  const contentSizeFlag = descriptor >>> 6;
  const singleSegment = (descriptor & 32) !== 0;
  const checksum = (descriptor & 4) !== 0;
  const dictFlag = descriptor & 3;
  const dictBytes = dictFlag === 3 ? 4 : dictFlag;
  const contentSizeBytes = contentSizeFlag === 0 ? singleSegment ? 1 : 0 : 1 << contentSizeFlag;
  offset += (singleSegment ? 0 : 1) + dictBytes + contentSizeBytes;
  for (; ; ) {
    if (buf.length - offset < 3) throw new Error("\u4F1A\u8BDD\u65E5\u5FD7\u5E27\u5934\u88AB\u622A\u65AD");
    const blockHeader = buf.readUIntLE(offset, 3);
    offset += 3;
    const lastBlock = (blockHeader & 1) !== 0;
    const blockType = blockHeader >>> 1 & 3;
    const blockSize = blockHeader >>> 3;
    const payloadBytes = blockType === 1 ? 1 : blockSize;
    if (buf.length - offset < payloadBytes) throw new Error("\u4F1A\u8BDD\u65E5\u5FD7\u5E27\u5185\u5BB9\u88AB\u622A\u65AD");
    offset += payloadBytes;
    if (lastBlock) break;
  }
  if (checksum) offset += 4;
  if (offset > buf.length) throw new Error("\u4F1A\u8BDD\u65E5\u5FD7\u5E27\u957F\u5EA6\u8D85\u51FA\u6587\u4EF6\u8303\u56F4");
  return offset;
}
function parseLog(filePath, expectedId) {
  const buf = readFileSync(filePath);
  const end = firstFrameEnd(buf);
  const plain = zstdDecompressSync(buf.subarray(0, end));
  const lineEnd = plain.indexOf(LF);
  if (lineEnd < 0) throw new Error("\u4F1A\u8BDD\u65E5\u5FD7\u7F3A\u5C11\u5934\u884C: " + filePath);
  let header;
  try {
    header = JSON.parse(plain.subarray(0, lineEnd).toString("utf8"));
  } catch {
    throw new Error("\u4F1A\u8BDD\u65E5\u5FD7\u5934\u884C\u4E0D\u662F\u5408\u6CD5 JSON: " + filePath);
  }
  if (typeof header !== "object" || header === null || String(header.id) !== expectedId) {
    throw new Error("\u4F1A\u8BDD\u65E5\u5FD7\u5934\u884C\u4E0E\u4F1A\u8BDD ID \u4E0D\u5339\u914D: " + filePath);
  }
  const record = header;
  if (typeof record.version !== "number") throw new Error("\u4F1A\u8BDD\u65E5\u5FD7\u5934\u884C\u7F3A\u5C11\u683C\u5F0F\u7248\u672C: " + filePath);
  return { buf, end, plain, lineEnd, header: record };
}
function readHeaderLine(filePath, expectedId) {
  return parseLog(filePath, expectedId).header;
}
function rewriteHeaderCwd(filePath, expectedId, cwd) {
  const { buf, end, plain, lineEnd, header } = parseLog(filePath, expectedId);
  header.cwd = cwd;
  const rewritten = Buffer.concat([Buffer.from(JSON.stringify(header) + "\n", "utf8"), plain.subarray(lineEnd + 1)]);
  const out = Buffer.concat([zstdCompressSync(rewritten), buf.subarray(end)]);
  const tmp = filePath + ".tmp-" + process.pid + "-" + Date.now();
  writeFileSync(tmp, out);
  try {
    renameSync(tmp, filePath);
  } catch {
    writeFileSync(filePath, out);
    rmSync(tmp, { force: true });
  }
}
var GENERATION_LOG = /^session(?:\.v[1-9]\d*)?\.jsonl(?:\.[a-z0-9]+)?$/;
function generationLogs(dir) {
  return readdirSync(dir).filter((name) => GENERATION_LOG.test(name)).map((name) => join(dir, name));
}
function moveSessionArtifacts(persistence, oldHeader, newHeader, oldLocation) {
  if (oldHeader.cwd === void 0) throw new Error("\u8BE5\u4F1A\u8BDD\u6CA1\u6709 cwd\uFF0C\u65E0\u6CD5\u79FB\u52A8");
  if (newHeader.cwd === void 0) throw new Error("\u76EE\u6807\u8DEF\u5F84\u4E3A\u7A7A");
  const oldFile = locateLogPath(persistence, oldHeader, oldLocation);
  const newFile = locateLogPath(persistence, newHeader);
  const oldDir = dirname(oldFile);
  const newDir = dirname(newFile);
  if (oldFile === newFile) return { from: oldDir, to: newDir, rewritten: 0 };
  if (oldDir === newDir) throw new Error("\u76EE\u6807\u8DEF\u5F84\u4E0E\u5F53\u524D\u8DEF\u5F84\u89E3\u6790\u5230\u4E86\u540C\u4E00\u4F1A\u8BDD\u76EE\u5F55");
  if (!existsSync(oldDir)) throw new Error("\u4F1A\u8BDD\u65E5\u5FD7\u76EE\u5F55\u4E0D\u5B58\u5728: " + oldDir);
  if (existsSync(newDir)) throw new Error("\u76EE\u6807\u4F4D\u7F6E\u5DF2\u5B58\u5728\u540C\u540D\u4F1A\u8BDD\u76EE\u5F55: " + newDir);
  const logs = generationLogs(oldDir);
  if (logs.length === 0) throw new Error("\u4F1A\u8BDD\u76EE\u5F55\u91CC\u6CA1\u6709\u53EF\u6539\u5199\u7684\u65E5\u5FD7: " + oldDir);
  for (const file of logs) readHeaderLine(file, newHeader.id);
  mkdirSync(dirname(newDir), { recursive: true });
  renameSync(oldDir, newDir);
  const done = [];
  try {
    for (const name of readdirSync(newDir)) {
      if (!GENERATION_LOG.test(name)) continue;
      const file = join(newDir, name);
      rewriteHeaderCwd(file, newHeader.id, newHeader.cwd);
      done.push(file);
    }
  } catch (error) {
    for (const file of done) {
      try {
        rewriteHeaderCwd(file, newHeader.id, oldHeader.cwd);
      } catch {
      }
    }
    try {
      renameSync(newDir, oldDir);
    } catch {
    }
    throw error;
  }
  return { from: oldDir, to: newDir, rewritten: done.length };
}

// src/live.ts
async function detachLiveSession(host, sessionId) {
  const sessions = host.get("sessions");
  if (sessions === void 0 || sessions === null) return false;
  const session = sessions.get(sessionId);
  if (session === void 0) return false;
  const agents = host.get("agents");
  if (agents?.get(sessionId)?.status === "running") {
    throw new Error("\u8BE5\u4F1A\u8BDD\u6B63\u5728\u6267\u884C\u56DE\u5408\uFF0C\u65E0\u6CD5\u79FB\u52A8\u3002\u8BF7\u7B49\u8FD9\u4E00\u8F6E\u7ED3\u675F\u540E\u91CD\u8BD5\u3002");
  }
  if (typeof sessions.liveEntryFor !== "function" || typeof sessions.detachEntered !== "function") {
    throw new Error("\u5F53\u524D DSH \u7248\u672C\u4E0D\u63D0\u4F9B\u5B89\u5168\u5173\u95ED\u4F1A\u8BDD\u7684\u63A5\u53E3\uFF0C\u65E0\u6CD5\u79FB\u52A8\u6B63\u5728\u4F7F\u7528\u7684\u4F1A\u8BDD\u3002\u8BF7\u5148\u5173\u95ED\u8BE5\u4F1A\u8BDD\u9875\u7B7E\u518D\u91CD\u8BD5\u3002");
  }
  const entry = sessions.liveEntryFor(session);
  sessions.detachEntered(entry);
  const deadline = Date.now() + 2e3;
  while (sessions.get(sessionId) !== void 0) {
    if (Date.now() > deadline) throw new Error("\u5173\u95ED\u4F1A\u8BDD\u8D85\u65F6\uFF1A\u5BBF\u4E3B\u4ECD\u6301\u6709\u8BE5\u4F1A\u8BDD\uFF0C\u5DF2\u4E2D\u6B62\u79FB\u52A8\u3002");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return true;
}

// src/ownership.ts
async function moveSessionOwnership(sessionId, oldWorkspace, targetWorkspace) {
  if (oldWorkspace !== void 0) await oldWorkspace.detachSession(sessionId);
  try {
    await targetWorkspace.attachSession(sessionId);
  } catch (error) {
    if (oldWorkspace !== void 0) {
      try {
        await oldWorkspace.attachSession(sessionId);
      } catch {
      }
    }
    throw error;
  }
}

// src/sandbox.ts
function capabilityKey(sessionId, root) {
  return JSON.stringify([sessionId, root]);
}
function releaseStaleCapability(provider, sessionId, oldRoot) {
  if (oldRoot === void 0 || provider.tempCapabilities === void 0) return;
  const key = capabilityKey(sessionId, oldRoot);
  const capability = provider.tempCapabilities.get(key);
  if (capability === void 0) return;
  provider.tempCapabilities.delete(key);
  try {
    capability.grant.dispose();
  } catch {
  }
  try {
    provider.removeTempDir?.(capability.dir);
  } catch {
  }
}
function warmSandboxRoot(host, sessionId, oldRoot, newRoot) {
  const provider = host.get("sandbox");
  if (provider === void 0 || provider === null || typeof provider.materializeAclGrant !== "function") {
    return { granted: "skipped", detail: "\u5F53\u524D\u6C99\u7BB1\u63D0\u4F9B\u65B9\u4E0D\u66B4\u9732 ACL \u6388\u6743\u5165\u53E3" };
  }
  releaseStaleCapability(provider, sessionId, oldRoot);
  try {
    provider.materializeAclGrant(sessionId, newRoot);
    return { granted: "granted" };
  } catch (error) {
    return { granted: "failed", detail: error instanceof Error ? error.message : String(error) };
  }
}

// src/projection.ts
function identityOf(header, inheritedEventCount) {
  return {
    formatVersion: header.version,
    createdAt: header.createdAt,
    ...header.cwd === void 0 ? {} : { cwd: header.cwd },
    isSeeded: header.isSeeded ?? false,
    inheritedEventCount
  };
}
function rowValue(entry) {
  if (entry !== null && typeof entry === "object" && "val" in entry) {
    return entry.val;
  }
  return entry;
}
function cachedProjectionRows(cache, header) {
  const raw = cache.checkpointRowsForHeader?.(header);
  if (raw !== void 0) {
    const decoded = {};
    for (const [key, entry] of Object.entries(raw)) decoded[key] = rowValue(entry);
    return decoded;
  }
  return cache.cachedSnapshot?.(header)?.values;
}
function isBound(cache, header, inheritedEventCount) {
  if (typeof cache.recordFor === "function") {
    return cache.recordFor(header.id, identityOf(header, inheritedEventCount)) !== void 0;
  }
  return cachedProjectionRows(cache, header) !== void 0;
}
async function waitForBound(cache, header, inheritedEventCount) {
  const deadline = Date.now() + 2500;
  for (; ; ) {
    if (isBound(cache, header, inheritedEventCount)) return true;
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
async function rebindProjectionCache(host, header, previous) {
  const cache = host.get("sessionProjectionCache");
  if (cache === void 0 || cache === null) return "unavailable";
  const inherited = typeof header.isSeeded === "boolean" && header.isSeeded ? void 0 : 0;
  if (inherited !== void 0 && isBound(cache, header, inherited)) return "bound";
  const query = host.get("sessionQuery");
  if (typeof query?.readSession === "function" && typeof cache.coldSnapshot === "function") {
    try {
      const snapshot = await query.readSession(header.id);
      const loadedHeader = headerOf(snapshot.session) ?? header;
      const cut = typeof snapshot.inheritedEventCount === "number" ? snapshot.inheritedEventCount : 0;
      const events = Array.isArray(snapshot.events) ? snapshot.events : void 0;
      if (events !== void 0) {
        cache.coldSnapshot(loadedHeader, cut, events);
        if (await waitForBound(cache, loadedHeader, cut)) return "folded";
      }
    } catch {
    }
  }
  if (previous.isSeeded === true) return "failed";
  if (typeof cache.recordFor === "function" && typeof cache.put === "function") {
    try {
      const stored = cache.recordFor(previous.id, identityOf(previous, 0));
      const rows = stored?.rows;
      if (rows !== void 0) {
        await cache.put(header.id, identityOf(header, 0), rows);
        if (await waitForBound(cache, header, 0)) return "retagged";
      }
    } catch {
    }
  }
  return "failed";
}
async function repairProjectionCaches(host, headers, concurrency = 4) {
  const report = { scanned: headers.length, repaired: 0, alreadyBound: 0, failed: 0 };
  const cache = host.get("sessionProjectionCache");
  if (cache === void 0 || cache === null) {
    report.failed = headers.length;
    return report;
  }
  let next = 0;
  const worker = async () => {
    for (; ; ) {
      const at = next++;
      if (at >= headers.length) return;
      const header = headers[at];
      if (header.isSeeded !== true && isBound(cache, header, 0)) {
        report.alreadyBound += 1;
        continue;
      }
      let outcome = "failed";
      try {
        outcome = await rebindProjectionCache(host, header, header);
      } catch {
        outcome = "failed";
      }
      if (outcome === "failed" || outcome === "unavailable") report.failed += 1;
      else report.repaired += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, 8)) }, worker));
  return report;
}

// src/routes.ts
var EDIT_FILE_WORKSPACE_API = {
  describe: "/api/dsh-edit-file-workspace/describe",
  move: "/api/dsh-edit-file-workspace/move",
  selftest: "/api/dsh-edit-file-workspace/selftest",
  repair: "/api/dsh-edit-file-workspace/repair",
  sandboxProbe: "/api/dsh-edit-file-workspace/sandbox-probe"
};
var MAX_BODY_BYTES = 64 * 1024;
function runConfined(argv, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), { cwd, windowsHide: true, stdio: "ignore" });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("\u6C99\u7BB1\u63A2\u9488\u8D85\u65F6"));
    }, 2e4);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code });
    });
  });
}
async function probeSandboxWrite(ctx, body) {
  const anyCtx = ctx;
  const root = typeof body.root === "string" ? body.root.trim() : "";
  if (root === "") throw new Error("\u7F3A\u5C11 root");
  const sessionId = typeof body.sessionId === "string" && body.sessionId !== "" ? body.sessionId : "dsh-edit-file-workspace-probe";
  const policyService = anyCtx.get?.("sandboxPolicy");
  if (policyService === void 0 || typeof policyService.resolve !== "function") throw new Error("sandboxPolicy \u670D\u52A1\u4E0D\u53EF\u7528");
  const sandbox = anyCtx.get?.("sandbox");
  if (sandbox === void 0 || typeof sandbox.confine !== "function") throw new Error("sandbox \u670D\u52A1\u4E0D\u53EF\u7528");
  const policy = policyService.resolve({ session: { id: sessionId, header: { cwd: root } }, mode: "workspace-write" });
  const marker = ".dsh-sandbox-probe-" + Date.now().toString(36) + ".txt";
  const confined = await sandbox.confine(["cmd", "/d", "/s", "/c", "echo probe> " + marker], policy);
  const { exitCode } = await runConfined(confined.argv, root);
  const wrote = existsSync2(join2(root, marker));
  if (wrote) rmSync2(join2(root, marker), { force: true });
  return {
    ok: wrote && exitCode === 0,
    root,
    mode: policy.mode,
    enforcement: confined.enforcement,
    exitCode,
    wrote
  };
}
function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" });
  res.end(JSON.stringify(body));
}
async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return void 0;
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return void 0;
  }
}
function titleOf(block) {
  const title = block?.values?.title;
  return typeof title === "string" && title.trim() !== "" ? title : void 0;
}
function liveTitle(ctx, session) {
  const projections = ctx.get?.("sessionProjections");
  if (projections === void 0) return void 0;
  try {
    return titleOf(projections.snapshot?.(session));
  } catch {
    return void 0;
  }
}
function storedTitle(ctx, header) {
  const cache = ctx.get?.("sessionProjectionCache");
  if (cache === void 0) return void 0;
  try {
    return titleOf(cachedProjectionRows(cache, header));
  } catch {
    return void 0;
  }
}
async function describeState(ctx, move) {
  const anyCtx = ctx;
  const registry = anyCtx.workspaceRegistry;
  const persistence = anyCtx.sessionPersistence;
  const sessions = anyCtx.sessions;
  const workspaces = registry.list().map((workspace) => ({
    workspaceId: String(workspace.id),
    path: workspace.path,
    title: workspace.title,
    sessionIds: [...workspace.sessionIds].map(String)
  }));
  const seen = /* @__PURE__ */ new Set();
  const items = [];
  for (const session of sessions.list()) {
    const id = String(session.id);
    seen.add(id);
    const workspace = workspaces.find((candidate) => candidate.sessionIds.includes(id));
    items.push({
      sessionId: id,
      title: liveTitle(ctx, session),
      cwd: session.header.cwd,
      workspaceId: workspace === void 0 ? null : workspace.workspaceId,
      live: true
    });
  }
  for (const header of await listHeaders(persistence)) {
    if (seen.has(header.id)) continue;
    seen.add(header.id);
    const workspace = workspaces.find((candidate) => candidate.sessionIds.includes(header.id));
    items.push({
      sessionId: header.id,
      title: storedTitle(ctx, header),
      cwd: header.cwd,
      workspaceId: workspace === void 0 ? null : workspace.workspaceId,
      live: false
    });
  }
  items.sort((left, right) => {
    const a = left.title ?? left.sessionId;
    const b = right.title ?? right.sessionId;
    return a.localeCompare(b);
  });
  return move === void 0 ? { workspaces, sessions: items } : { workspaces, sessions: items, move };
}
async function canonicalPath(path) {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}
function samePath(left, right) {
  if (left === right) return true;
  return process.platform === "win32" && left.toLowerCase() === right.toLowerCase();
}
async function reindexHeader(registry, header) {
  if (typeof registry.indexHeader === "function") {
    await registry.indexHeader(header);
    return;
  }
  if (typeof registry.indexHeaders === "function") {
    await registry.indexHeaders([header]);
    return;
  }
  throw new Error("\u5F53\u524D DSH \u7248\u672C\u7684 workspaceRegistry \u4E0D\u63D0\u4F9B\u5934\u7D22\u5F15\u66F4\u65B0\uFF0C\u65E0\u6CD5\u79FB\u52A8\u4F1A\u8BDD");
}
async function moveArtifactsWithRetry(persistence, oldHeader, newHeader, location) {
  const delays = [0, 120, 250, 400];
  let lastError;
  for (const delay of delays) {
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      moveSessionArtifacts(persistence, oldHeader, newHeader, location);
      return;
    } catch (error) {
      const code = error.code;
      if (code !== "EBUSY" && code !== "EPERM" && code !== "EACCES" && code !== "ENOTEMPTY") throw error;
      lastError = error;
    }
  }
  throw lastError;
}
async function moveSession(ctx, body) {
  const anyCtx = ctx;
  const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
  if (sessionId === "") throw new Error("\u7F3A\u5C11 sessionId");
  const sessions = anyCtx.sessions;
  const live = sessions.get(sessionId) !== void 0;
  const registry = anyCtx.workspaceRegistry;
  const persistence = anyCtx.sessionPersistence;
  const stored = await findSnapshot(persistence, sessionId);
  if (stored === void 0) throw new Error("\u672A\u627E\u5230\u8BE5\u4F1A\u8BDD");
  const oldHeader = stored.header;
  if (oldHeader.cwd === void 0) throw new Error("\u8BE5\u4F1A\u8BDD\u6CA1\u6709 cwd\uFF0C\u65E0\u6CD5\u79FB\u52A8");
  const oldWorkspace = registry.list().find((workspace) => [...workspace.sessionIds].map(String).includes(sessionId));
  const rawWorkspaceId = body.workspaceId;
  const rawPath = typeof body.path === "string" ? body.path.trim() : "";
  const wantsUngrouped = rawPath === "" && (rawWorkspaceId === null || rawWorkspaceId === void 0 || rawWorkspaceId === "");
  if (wantsUngrouped) {
    if (oldWorkspace !== void 0) await oldWorkspace.detachSession(sessionId);
    return describeState(ctx);
  }
  let targetPath;
  let targetWorkspace;
  if (rawPath !== "") {
    targetPath = await realpath(rawPath);
  } else {
    targetWorkspace = registry.get(String(rawWorkspaceId));
    if (targetWorkspace === void 0) throw new Error("\u76EE\u6807\u5DE5\u4F5C\u533A\u4E0D\u5B58\u5728");
    targetPath = targetWorkspace.path;
  }
  let projection;
  let sandbox;
  let liveClosed = false;
  if (!samePath(targetPath, await canonicalPath(oldHeader.cwd))) {
    if (live) liveClosed = await detachLiveSession(anyCtx, sessionId);
    const newHeader = { ...oldHeader, cwd: targetPath };
    try {
      await moveArtifactsWithRetry(persistence, oldHeader, newHeader, stored.location);
      await reindexHeader(registry, newHeader);
      projection = await rebindProjectionCache(anyCtx, newHeader, oldHeader);
      sandbox = warmSandboxRoot(anyCtx, sessionId, oldHeader.cwd, targetPath);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(liveClosed ? detail + "\uFF08\u5DF2\u4E3A\u8BE5\u4F1A\u8BDD\u5173\u95ED\u9875\u7B7E\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\uFF09" : detail);
    }
  }
  if (targetWorkspace === void 0) targetWorkspace = await registry.resolveByPath(targetPath);
  if (targetWorkspace === void 0) targetWorkspace = await registry.create(targetPath, basename(targetPath));
  const previousOwner = oldWorkspace !== void 0 && String(oldWorkspace.id) !== String(targetWorkspace.id) ? oldWorkspace : void 0;
  await moveSessionOwnership(sessionId, previousOwner, targetWorkspace);
  return describeState(
    ctx,
    projection === void 0 && sandbox === void 0 ? void 0 : { projection: projection ?? "bound", liveClosed, ...sandbox === void 0 ? {} : { sandbox } }
  );
}
async function selfTest(ctx) {
  const anyCtx = ctx;
  const persistence = anyCtx.sessionPersistence;
  const raw = await persistence.list();
  const headers = await listHeaders(persistence);
  const sessions = anyCtx.sessions.list();
  const liveIds = new Set(sessions.map((session) => String(session.id)));
  const cache = anyCtx.get?.("sessionProjectionCache");
  let titled = 0;
  let bound = 0;
  let unbound = 0;
  for (const header of headers) {
    if (storedTitle(ctx, header) !== void 0) titled += 1;
    if (cache?.recordFor === void 0) continue;
    try {
      const identity = { formatVersion: header.version, createdAt: header.createdAt, ...header.cwd === void 0 ? {} : { cwd: header.cwd }, isSeeded: header.isSeeded ?? false, inheritedEventCount: 0 };
      if (header.isSeeded === true) continue;
      if (cache.recordFor(header.id, identity) !== void 0) bound += 1;
      else unbound += 1;
    } catch {
      unbound += 1;
    }
  }
  const probe = headers.length === 0 ? void 0 : await findSnapshot(persistence, headers[0].id);
  const artifacts = {
    locationFromSnapshot: probe?.location !== void 0 || raw.some((snapshot) => snapshotLocation(snapshot) !== void 0),
    locate: typeof persistence.locate === "function"
  };
  return {
    persistence: {
      listed: raw.length,
      normalized: headers.length,
      unreadable: raw.length - headers.length
    },
    artifacts,
    sessions: {
      live: sessions.length,
      cold: headers.filter((header) => !liveIds.has(header.id)).length,
      titled,
      titleMissing: headers.length - titled,
      projectionBound: bound,
      projectionUnbound: unbound
    },
    workspaces: anyCtx.workspaceRegistry.list().length,
    services: {
      sessionQuery: anyCtx.get?.("sessionQuery") !== void 0,
      sessionProjectionCache: cache !== void 0,
      sessionProjections: anyCtx.get?.("sessionProjections") !== void 0
    }
  };
}
async function repairColdProjections(ctx) {
  const anyCtx = ctx;
  const persistence = anyCtx.sessionPersistence;
  const live = new Set(anyCtx.sessions.list().map((session) => String(session.id)));
  const cold = (await listHeaders(persistence)).filter((header) => !live.has(header.id));
  return await repairProjectionCaches(anyCtx, cold);
}
function makeEditFileWorkspaceRoutes(ctx) {
  const describe = {
    kind: "exact",
    path: EDIT_FILE_WORKSPACE_API.describe,
    handler: async (req, res) => {
      if (req.method !== "GET" && req.method !== "POST") return json(res, 405, { ok: false, error: "method-not-allowed" });
      if (!isLoopbackRequest(req)) return json(res, 403, { ok: false, error: "forbidden" });
      try {
        json(res, 200, { ok: true, value: await describeState(ctx) });
      } catch (error) {
        json(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  };
  const move = {
    kind: "exact",
    path: EDIT_FILE_WORKSPACE_API.move,
    handler: async (req, res) => {
      if (req.method !== "POST") return json(res, 405, { ok: false, error: "method-not-allowed" });
      if (!isLoopbackRequest(req)) return json(res, 403, { ok: false, error: "forbidden" });
      const body = await readJsonBody(req);
      if (body === void 0 || typeof body !== "object" || body === null) {
        return json(res, 400, { ok: false, error: "unreadable JSON body" });
      }
      try {
        json(res, 200, { ok: true, value: await moveSession(ctx, body) });
      } catch (error) {
        json(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  };
  const selftest = {
    kind: "exact",
    path: EDIT_FILE_WORKSPACE_API.selftest,
    handler: async (req, res) => {
      if (req.method !== "GET" && req.method !== "POST") return json(res, 405, { ok: false, error: "method-not-allowed" });
      if (!isLoopbackRequest(req)) return json(res, 403, { ok: false, error: "forbidden" });
      try {
        json(res, 200, { ok: true, value: await selfTest(ctx) });
      } catch (error) {
        json(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  };
  const repair = {
    kind: "exact",
    path: EDIT_FILE_WORKSPACE_API.repair,
    handler: async (req, res) => {
      if (req.method !== "POST") return json(res, 405, { ok: false, error: "method-not-allowed" });
      if (!isLoopbackRequest(req)) return json(res, 403, { ok: false, error: "forbidden" });
      try {
        json(res, 200, { ok: true, value: await repairColdProjections(ctx) });
      } catch (error) {
        json(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  };
  const sandboxProbe = {
    kind: "exact",
    path: EDIT_FILE_WORKSPACE_API.sandboxProbe,
    handler: async (req, res) => {
      if (req.method !== "POST") return json(res, 405, { ok: false, error: "method-not-allowed" });
      if (!isLoopbackRequest(req)) return json(res, 403, { ok: false, error: "forbidden" });
      const body = await readJsonBody(req);
      if (body === void 0 || typeof body !== "object" || body === null) {
        return json(res, 400, { ok: false, error: "unreadable JSON body" });
      }
      try {
        json(res, 200, { ok: true, value: await probeSandboxWrite(ctx, body) });
      } catch (error) {
        json(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  };
  return [describe, move, selftest, repair, sandboxProbe];
}

// src/index.ts
var inject = ["webServer", "workspaceRegistry", "sessionPersistence", "sessions"];
function apply(ctx) {
  ctx.effect(() => {
    const disposers = makeEditFileWorkspaceRoutes(ctx).map((route) => ctx.webServer.register(route));
    return () => {
      for (const dispose of disposers) dispose();
    };
  }, "dsh-edit-file-workspace: routes");
}
export {
  apply,
  inject
};
