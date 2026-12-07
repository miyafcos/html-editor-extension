const { default: assert } = await import("node:" + "assert/strict");
const { default: test } = await import("node:" + "test");

const localSearch: typeof import("./localsearch") = await import(new URL("./localsearch.ts", import.meta.url).href);
const {
  createLocalSearchClient,
  fileUrlToWindowsPath,
  frameLocalSearchRequest,
  LocalSearchClientError,
  normalizeLocalSearchQuery,
  openTypedPath,
  parseTypedLocalPath
} = localSearch;

type LocalNativePort = import("./localsearch").LocalNativePort;
type LocalSearchRequest = import("./localsearch").LocalSearchRequest;

class FakeEvent<T> {
  private readonly listeners = new Set<(value: T) => void>();

  addListener(listener: (value: T) => void): void {
    this.listeners.add(listener);
  }

  removeListener(listener: (value: T) => void): void {
    this.listeners.delete(listener);
  }

  get size(): number {
    return this.listeners.size;
  }

  emit(value: T): void {
    for (const listener of [...this.listeners]) listener(value);
  }
}

class FakePort implements LocalNativePort {
  readonly sent: LocalSearchRequest[] = [];
  readonly onMessage = new FakeEvent<unknown>();
  readonly onDisconnect = new FakeEvent<LocalNativePort>();
  disconnected = false;
  autoHello = true;
  autoCancel = false;
  helloDelayMs = 0;
  engineState = "ready";
  protocol = 1;
  throwOnOp: LocalSearchRequest["op"] | null = null;

  postMessage(message: LocalSearchRequest): void {
    if (this.throwOnOp === message.op) throw new Error("message too large");
    this.sent.push(message);
    if (message.op === "hello" && this.autoHello) {
      const reply = () => this.onMessage.emit({
        requestId: message.requestId,
        ok: true,
        op: "hello",
        protocol: this.protocol,
        engine: { state: this.engineState }
      });
      if (this.helloDelayMs > 0) setTimeout(reply, this.helloDelayMs);
      else queueMicrotask(reply);
    }
  }

  disconnect(): void {
    if (this.disconnected) return;
    this.disconnected = true;
    this.onDisconnect.emit(this);
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("frameLocalSearchRequest adds the protocol version and string requestId", () => {
  assert.deepEqual(frameLocalSearchRequest("r7", { op: "count", query: "report" }), {
    version: 1,
    requestId: "r7",
    op: "count",
    query: "report"
  });
});

test("normalizeLocalSearchQuery trims terms and allows one CJK character only", () => {
  assert.equal(normalizeLocalSearchQuery("  report  "), "report");
  assert.equal(normalizeLocalSearchQuery("弘"), "弘");
  assert.equal(normalizeLocalSearchQuery("々"), "々");
  assert.equal(normalizeLocalSearchQuery("\u{20000}"), "\u{20000}");
  assert.equal(normalizeLocalSearchQuery("a"), null);
  assert.equal(normalizeLocalSearchQuery("  "), null);
});

test("responses settle only the pending request with the same requestId", async () => {
  const port = new FakePort();
  const client = createLocalSearchClient({ connect: () => port, timeoutMs: 100 });
  const promise = client.search("alpha", 20);
  await flushMicrotasks();
  const request = port.sent.find((message) => message.op === "search");
  if (!request) throw new Error("search request was not sent");

  let settled = false;
  void promise.then(() => { settled = true; });
  port.onMessage.emit({ requestId: "r999", ok: true, op: "search", results: [], nextCursor: null });
  await flushMicrotasks();
  assert.equal(settled, false);

  port.onMessage.emit({ requestId: request.requestId, ok: true, op: "search", results: [], nextCursor: null });
  assert.equal((await promise).requestId, request.requestId);
});

test("a newer search cancels its predecessor and discards the stale response", async () => {
  const port = new FakePort();
  const client = createLocalSearchClient({ connect: () => port, timeoutMs: 100 });
  const first = client.search("alpha", 20);
  await flushMicrotasks();
  const firstRequest = port.sent.find((message) => message.op === "search");
  if (!firstRequest) throw new Error("first search request was not sent");

  const second = client.search("beta", 20);
  await flushMicrotasks();
  const cancelRequest = port.sent.find((message) => message.op === "cancel");
  const searchRequests = port.sent.filter((message) => message.op === "search");
  if (!cancelRequest || cancelRequest.op !== "cancel") throw new Error("cancel request was not sent");
  assert.equal(cancelRequest.targetRequestId, firstRequest.requestId);
  assert.equal(searchRequests.length, 2);
  const secondRequest = searchRequests[1];

  assert.equal((await first).state, "cancelled");
  let secondSettled = false;
  void second.then(() => { secondSettled = true; });
  port.onMessage.emit({ requestId: firstRequest.requestId, ok: true, op: "search", results: [{ resultId: "old" }] });
  await flushMicrotasks();
  assert.equal(secondSettled, false);

  port.onMessage.emit({ requestId: secondRequest.requestId, ok: true, op: "search", results: [], nextCursor: null });
  assert.equal((await second).requestId, secondRequest.requestId);
});

test("a request timeout rejects, disconnects the port, and moves the client to error", async () => {
  const port = new FakePort();
  const client = createLocalSearchClient({ connect: () => port, timeoutMs: 10 });
  await assert.rejects(client.search("timeout", 20), /timed out/);
  assert.equal(client.getState(), "error");
  assert.equal(port.disconnected, true);
  assert.equal(port.onMessage.size, 0);
  assert.equal(port.onDisconnect.size, 0);
});

const pathCases = [
  ["Japanese", "file:///C:/資料/弘学館.html", "C:\\資料\\弘学館.html"],
  ["spaces", "file:///C:/My Files/final report.pdf", "C:\\My Files\\final report.pdf"],
  ["percent-encoded spaces", "file:///C:/My%20Files/final%20report.pdf", "C:\\My Files\\final report.pdf"],
  ["hash", "file:///C:/Reports/topic%23one.html", "C:\\Reports\\topic#one.html"],
  ["real fragment", "file:///C:/Reports/topic%23one.html#section", "C:\\Reports\\topic#one.html"],
  ["encoded slash stays in the name", "file:///C:/Reports/a%2Fb.html", "C:\\Reports\\a/b.html"]
] as const;

for (const [label, url, expected] of pathCases) {
  test(`fileUrlToWindowsPath converts ${label}`, () => {
    assert.equal(fileUrlToWindowsPath(url), expected);
  });
}

test("overlapping searches during hello send only the latest query (MED-1)", async () => {
  const port = new FakePort();
  port.helloDelayMs = 40;
  const client = createLocalSearchClient({ connect: () => port, timeoutMs: 400 });
  const first = client.search("alpha", 20);
  const firstCancelled = assert.rejects(
    first,
    (error: unknown) => error instanceof LocalSearchClientError && error.state === "cancelled"
  );
  const second = client.search("beta", 20);
  await delay(80);
  const searches = port.sent.filter((message) => message.op === "search");
  assert.equal(searches.length, 1);
  assert.equal(searches[0]?.query, "beta");
  await firstCancelled;
  port.onMessage.emit({ requestId: searches[0].requestId, ok: true, op: "search", results: [], nextCursor: null });
  assert.equal((await second).requestId, searches[0].requestId);
});

test("the next search is dispatched without waiting for a cancel reply (MED-2)", async () => {
  const port = new FakePort();
  const client = createLocalSearchClient({ connect: () => port, timeoutMs: 200 });
  const first = client.search("alpha", 20);
  await flushMicrotasks();
  const second = client.search("beta", 20);
  await flushMicrotasks();
  const ops = port.sent.map((message) => message.op);
  const cancelAt = ops.indexOf("cancel");
  const secondSearchAt = ops.lastIndexOf("search");
  assert.ok(cancelAt >= 0 && secondSearchAt > cancelAt);
  assert.equal((await first).state, "cancelled");
  const secondRequest = port.sent.filter((message) => message.op === "search")[1];
  port.onMessage.emit({ requestId: secondRequest.requestId, ok: true, op: "search", results: [], nextCursor: null });
  await second;
});

test("cancel of a request that is no longer pending does not send a cancel frame (MED-3)", async () => {
  const port = new FakePort();
  const client = createLocalSearchClient({ connect: () => port, timeoutMs: 200 });
  const first = client.search("alpha", 20);
  await flushMicrotasks();
  const request = port.sent.find((message) => message.op === "search");
  if (!request) throw new Error("search request was not sent");
  port.onMessage.emit({ requestId: request.requestId, ok: true, op: "search", results: [], nextCursor: null });
  await first;
  const before = port.sent.filter((message) => message.op === "cancel").length;
  const reply = await client.cancel(request.requestId);
  assert.equal(reply.cancelled, false);
  assert.equal(port.sent.filter((message) => message.op === "cancel").length, before);
});

test("disconnect during hello maps to unavailable with a 30s window (MED-4)", async () => {
  const port = new FakePort();
  port.autoHello = false;
  let clock = 1_000;
  const client = createLocalSearchClient({
    connect: () => port,
    timeoutMs: 5_000,
    unavailableRetryMs: 30_000,
    now: () => clock,
    readLastError: () => "Native host has exited."
  });
  const pendingSearch = client.search("alpha", 20);
  await flushMicrotasks();
  port.onDisconnect.emit(port);
  await assert.rejects(pendingSearch, (error: unknown) => (
    error instanceof LocalSearchClientError && error.state === "unavailable"
  ));
  assert.equal(client.getState(), "unavailable");
  clock += 10_000;
  await assert.rejects(client.search("beta", 20), (error: unknown) => (
    error instanceof LocalSearchClientError && error.state === "unavailable"
  ));
  assert.equal(port.sent.filter((message) => message.op === "hello").length, 1);
});

test("a stale port disconnect does not tear down the current port (CRT-1)", async () => {
  const stale = new FakePort();
  const current = new FakePort();
  let connections = 0;
  let clock = 1_000;
  const client = createLocalSearchClient({
    connect: () => {
      connections += 1;
      return connections === 1 ? stale : current;
    },
    timeoutMs: 15,
    unavailableRetryMs: 30,
    now: () => clock
  });
  await assert.rejects(client.search("timeout", 20), /timed out/);
  assert.equal(stale.disconnected, true);
  clock += 40;
  const retry = client.search("alpha", 20);
  await flushMicrotasks();
  current.onDisconnect.emit(stale);
  await flushMicrotasks();
  assert.equal(client.getState(), "ready");
  const request = current.sent.find((message) => message.op === "search");
  if (!request) throw new Error("retry search was not sent");
  current.onMessage.emit({ requestId: request.requestId, ok: true, op: "search", results: [], nextCursor: null });
  await retry;
  assert.equal(connections, 2);
});

test("an unusable engine is kept on the client and does not reconnect (HGH-3 / CRT-1)", async () => {
  let connections = 0;
  const port = new FakePort();
  port.engineState = "everything-not-running";
  const client = createLocalSearchClient({
    connect: () => {
      connections += 1;
      return port;
    },
    timeoutMs: 200
  });
  await assert.rejects(client.search("alpha", 20), (error: unknown) => (
    error instanceof LocalSearchClientError && error.state === "everything-not-running"
  ));
  await assert.rejects(client.search("beta", 20), (error: unknown) => (
    error instanceof LocalSearchClientError && error.state === "everything-not-running"
  ));
  assert.equal(connections, 1);
  assert.equal(port.disconnected, false);
  assert.equal(client.getState(), "error");
  assert.equal(port.sent.filter((message) => message.op === "search").length, 0);
});

test("the first timeout retries immediately; two consecutive timeouts enter the 30s window (NEW-3)", async () => {
  let connections = 0;
  let clock = 5_000;
  const ports: FakePort[] = [];
  const client = createLocalSearchClient({
    connect: () => {
      connections += 1;
      const port = new FakePort();
      ports.push(port);
      return port;
    },
    timeoutMs: 10,
    unavailableRetryMs: 30_000,
    now: () => clock
  });
  await assert.rejects(client.search("timeout", 20), /timed out/);
  assert.equal(connections, 1);
  clock += 1_000;
  await assert.rejects(client.search("again", 20), /timed out/);
  assert.equal(connections, 2);
  clock += 1_000;
  await assert.rejects(client.search("third", 20), (error: unknown) => (
    error instanceof LocalSearchClientError && error.state === "error"
  ));
  assert.equal(connections, 2);
  clock += 30_000;
  const retry = client.search("later", 20);
  await flushMicrotasks();
  assert.equal(connections, 3);
  const request = ports[2]?.sent.find((message) => message.op === "search");
  if (!request) throw new Error("backoff retry did not send search");
  ports[2].onMessage.emit({ requestId: request.requestId, ok: true, op: "search", results: [], nextCursor: null });
  await retry;
});

test("a postMessage throw tears the port down and enters the error window (NEW-1)", async () => {
  let connections = 0;
  let clock = 1_000;
  const ports: FakePort[] = [];
  const client = createLocalSearchClient({
    connect: () => {
      connections += 1;
      const port = new FakePort();
      if (connections === 1) port.throwOnOp = "search";
      ports.push(port);
      return port;
    },
    timeoutMs: 200,
    unavailableRetryMs: 30_000,
    now: () => clock
  });
  await assert.rejects(client.search("alpha", 20), /too large/);
  const helloPort = ports[0];
  if (!helloPort) throw new Error("hello port was not created");
  assert.equal(client.getState(), "error");
  assert.equal(helloPort.disconnected, true);
  assert.equal(helloPort.onMessage.size, 0);
  assert.equal(helloPort.onDisconnect.size, 0);
  clock += 1_000;
  await assert.rejects(client.search("beta", 20), (error: unknown) => (
    error instanceof LocalSearchClientError && error.state === "error"
  ));
  assert.equal(connections, 1);
  clock += 30_000;
  const retry = client.search("gamma", 20);
  await flushMicrotasks();
  assert.equal(connections, 2);
  const request = ports[1]?.sent.find((message) => message.op === "search");
  if (!request) throw new Error("NEW-1 retry did not send search");
  ports[1].onMessage.emit({ requestId: request.requestId, ok: true, op: "search", results: [], nextCursor: null });
  await retry;
});

test("an unusable engine re-sends hello on the same port after 30s (NEW-2)", async () => {
  let connections = 0;
  let clock = 1_000;
  const port = new FakePort();
  port.engineState = "everything-not-running";
  const client = createLocalSearchClient({
    connect: () => {
      connections += 1;
      return port;
    },
    timeoutMs: 200,
    unavailableRetryMs: 30_000,
    now: () => clock
  });
  await assert.rejects(client.search("alpha", 20), (error: unknown) => (
    error instanceof LocalSearchClientError && error.state === "everything-not-running"
  ));
  assert.equal(port.sent.filter((message) => message.op === "hello").length, 1);
  clock += 30_000;
  port.engineState = "ready";
  const retry = client.search("beta", 20);
  await flushMicrotasks();
  assert.equal(connections, 1);
  assert.equal(port.disconnected, false);
  assert.equal(port.sent.filter((message) => message.op === "hello").length, 2);
  const request = port.sent.find((message) => message.op === "search");
  if (!request) throw new Error("NEW-2 retry did not send search");
  port.onMessage.emit({ requestId: request.requestId, ok: true, op: "search", results: [], nextCursor: null });
  await retry;
  assert.equal(client.getState(), "ready");
});

const typedPathCases = [
  ["drive backslash directory", "C:\\Users\\demo\\reports", { path: "C:\\Users\\demo\\reports", kind: "directory" }],
  ["drive forward-slash directory", "C:/Users/demo/reports", { path: "C:\\Users\\demo\\reports", kind: "directory" }],
  ["drive root", "C:\\", { path: "C:\\", kind: "directory" }],
  ["trailing slash directory", "C:\\Users\\demo\\reports\\", { path: "C:\\Users\\demo\\reports", kind: "directory" }],
  ["file URL html", "file:///C:/Users/demo/x.html", { path: "C:\\Users\\demo\\x.html", kind: "file" }],
  ["UNC directory", "\\\\server\\share\\docs", { path: "\\\\server\\share\\docs", kind: "directory" }],
  ["quoted path", "\"C:\\Users\\demo\\reports\"", { path: "C:\\Users\\demo\\reports", kind: "directory" }],
  ["not a path", "report", null],
  ["drive letter only", "C:", null],
  ["dot directory", "C:\\Users\\x\\.claude", { path: "C:\\Users\\x\\.claude", kind: "directory" }],
  ["version directory", "C:\\work\\v1.2", { path: "C:\\work\\v1.2", kind: "directory" }],
  ["uppercase file url", "FILE:///C:/Users/demo/x.html", { path: "C:\\Users\\demo\\x.html", kind: "file" }],
  ["localhost file url", "file://localhost/C:/Users/demo/x.html", { path: "C:\\Users\\demo\\x.html", kind: "file" }],
  ["uppercase localhost file url", "FILE://localhost/C:/Users/demo/x.html", { path: "C:\\Users\\demo\\x.html", kind: "file" }],
  ["unix file url rejected", "file:///etc/passwd", null]
] as const;

for (const [label, input, expected] of typedPathCases) {
  test(`parseTypedLocalPath handles ${label}`, () => {
    assert.deepEqual(parseTypedLocalPath(input), expected);
  });
}

test("open sends act with action open and a directory path", async () => {
  const port = new FakePort();
  const client = createLocalSearchClient({ connect: () => port, timeoutMs: 100 });
  const promise = client.open({ path: "C:\\Users\\demo\\reports" });
  await flushMicrotasks();
  const request = port.sent.find((message) => message.op === "act");
  if (!request || request.op !== "act") throw new Error("open request was not sent");
  assert.equal(request.action, "open");
  assert.equal("path" in request ? request.path : undefined, "C:\\Users\\demo\\reports");
  port.onMessage.emit({
    requestId: request.requestId,
    ok: true,
    op: "act",
    action: "open",
    state: "opened"
  });
  assert.equal((await promise).state, "opened");
});

test("openTypedPath falls back to reveal when open returns invalid-request", async () => {
  const port = new FakePort();
  const client = createLocalSearchClient({ connect: () => port, timeoutMs: 100 });
  const promise = openTypedPath(client, "C:\\Users\\x\\.claude");
  await flushMicrotasks();
  const openRequest = port.sent.find((message) => message.op === "act");
  if (!openRequest || openRequest.op !== "act") throw new Error("open request was not sent");
  assert.equal(openRequest.action, "open");
  assert.equal("path" in openRequest ? openRequest.path : undefined, "C:\\Users\\x\\.claude");
  port.onMessage.emit({
    requestId: openRequest.requestId,
    ok: false,
    op: "act",
    action: "open",
    state: "invalid-request"
  });
  await flushMicrotasks();
  const actRequests = port.sent.filter((message) => message.op === "act");
  assert.equal(actRequests.length, 2);
  const revealRequest = actRequests[1];
  if (!revealRequest || revealRequest.op !== "act") throw new Error("reveal fallback was not sent");
  assert.equal(revealRequest.action, "reveal");
  assert.equal("path" in revealRequest ? revealRequest.path : undefined, "C:\\Users\\x\\.claude");
  port.onMessage.emit({
    requestId: revealRequest.requestId,
    ok: true,
    op: "act",
    action: "reveal",
    state: "revealed"
  });
  assert.equal((await promise).state, "revealed");
});

test("openTypedPath does not reveal when open succeeds", async () => {
  const port = new FakePort();
  const client = createLocalSearchClient({ connect: () => port, timeoutMs: 100 });
  const promise = openTypedPath(client, "C:\\Users\\demo\\reports");
  await flushMicrotasks();
  const openRequest = port.sent.find((message) => message.op === "act");
  if (!openRequest || openRequest.op !== "act") throw new Error("open request was not sent");
  port.onMessage.emit({
    requestId: openRequest.requestId,
    ok: true,
    op: "act",
    action: "open",
    state: "opened"
  });
  assert.equal((await promise).state, "opened");
  await flushMicrotasks();
  assert.equal(port.sent.filter((message) => message.op === "act").length, 1);
});

test("cancelInflight supersedes a connecting search without sending query-too-short (LOW-3)", async () => {
  const port = new FakePort();
  port.helloDelayMs = 40;
  const client = createLocalSearchClient({ connect: () => port, timeoutMs: 400 });
  const first = client.search("alpha", 20);
  const firstCancelled = assert.rejects(
    first,
    (error: unknown) => error instanceof LocalSearchClientError && error.state === "cancelled"
  );
  await flushMicrotasks();
  client.cancelInflight();
  await delay(60);
  await firstCancelled;
  assert.equal(port.sent.filter((message) => message.op === "search").length, 0);
});
