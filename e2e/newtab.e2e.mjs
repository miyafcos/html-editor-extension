// HTML Hub new-tab E2E (CDP, zero dependencies, Node 24 WebSocket).
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { HUB_INDEX_CACHE_KEY, HUB_INDEX_SETTINGS_KEY } from "../src/newtab/hubindex.ts";
import { formatPreviewSize, S } from "../src/newtab/strings.ts";
import { hubTagMockScript, treeFixture, verifyHubTreeFlow } from "./hub-tree-flow.mjs";

const CHROME = "C:/Users/miyaz/tools/chrome-for-testing/chrome/win64-150.0.7871.115/chrome-win64/chrome.exe";
const DIST = "C:/Users/miyaz/html-editor-extension/dist";
const PROFILE = `C:/Users/miyaz/html-editor-extension/e2e/e2e-profile/newtab-${process.pid}-${Date.now()}`;
const PORT = 9600 + (process.pid % 300);
const CDP_COMMAND_TIMEOUT_MS = 30000;
const FILE_HTML = "file:///C:/Users/miyaz/html-editor-extension/src/newtab/index.html";
const WEB_URL = "https://example.com/";
const PDF_URL = "https://example.com/y.pdf";
const REPEAT_URL = `https://example.com/?hub-e2e=${Date.now()}`;
// Commit 7b4e5da, same 140-row fixture and performance.now() sample: 358.7, 336.0, 345.9 ms (median 345.9).
const V013_DENSE_RENDER_BASELINE_MS = 345.9;
// Parent-verified v0.14.0 (abd804b) render time under the accepted 140-row lane.
const V014_HUB_INDEX_RENDER_BASELINE_MS = 368.7;

const HUB_INDEX_SMALL_PATH = join(PROFILE, "hub-index-small", "mobile", "search.json");
const SINGLE_VISIT_PATH = join(PROFILE, "single-visit.html");
const HUB_INDEX_PERF_PATH = join(PROFILE, "hub-index-perf", "mobile", "search.json");
const HUB_INDEX_MISSING_PATH = join(PROFILE, "hub-index-missing", "mobile", "search.json");
const HUB_INDEX_SMALL_URL = pathToFileURL(HUB_INDEX_SMALL_PATH).href;
const HUB_INDEX_PERF_URL = pathToFileURL(HUB_INDEX_PERF_PATH).href;
const HUB_INDEX_MISSING_URL = pathToFileURL(HUB_INDEX_MISSING_PATH).href;

function hubIndexFixtureRow({ id, title, description = "", category = "FixtureCase", tags = [], prefix = "report", ...metadata }) {
  return {
    i: id,
    t: title,
    d: description,
    c: category,
    r: "knowledge",
    m: "2026-08-31T00:00:00+09:00",
    p: `docs/${prefix}__${id}.html`,
    f: false,
    g: tags,
    s: "fixture",
    ...metadata
  };
}

const HUB_INDEX_FIXTURE_IDS = {
  description: "111111111111",
  tag: "222222222222",
  duplicate: "333333333333",
  dedupControl: "444444444444",
  unifiedA: "555555555555",
  unifiedB: "666666666666",
  otherCase: "777777777777",
  groupLatest: "101010101010",
  groupFirst: "101010101011",
  groupMiddle: "101010101012",
  disposable: "202020202020",
  converted: "202020202021"
};
const hubIndexSmallRows = [
  hubIndexFixtureRow({ id: HUB_INDEX_FIXTURE_IDS.description, title: "Description-only document", description: "The hidden descneedle appears only in this description." }),
  hubIndexFixtureRow({ id: HUB_INDEX_FIXTURE_IDS.tag, title: "Tag-only document", tags: ["tagneedle"] }),
  hubIndexFixtureRow({ id: HUB_INDEX_FIXTURE_IDS.duplicate, title: "dedupneedle duplicate", prefix: "duplicate" }),
  hubIndexFixtureRow({ id: HUB_INDEX_FIXTURE_IDS.dedupControl, title: "dedupneedle control", prefix: "control" }),
  hubIndexFixtureRow({ id: HUB_INDEX_FIXTURE_IDS.unifiedA, title: "casefilter unified one", category: "UnifiedCase" }),
  hubIndexFixtureRow({ id: HUB_INDEX_FIXTURE_IDS.unifiedB, title: "casefilter unified two", category: "UnifiedCase", tags: ["one", "two", "three", "four"] }),
  hubIndexFixtureRow({ id: HUB_INDEX_FIXTURE_IDS.otherCase, title: "casefilter other", category: "OtherCase" }),
  hubIndexFixtureRow({ id: HUB_INDEX_FIXTURE_IDS.groupLatest, title: "Versioned material", gk: "versions", gn: 3 }),
  hubIndexFixtureRow({ id: HUB_INDEX_FIXTURE_IDS.groupFirst, title: "Versioned material", description: "revision Ａ1 memo", gk: "versions", gl: false, m: "2026-08-20T00:00:00+09:00" }),
  hubIndexFixtureRow({ id: HUB_INDEX_FIXTURE_IDS.groupMiddle, title: "Versioned material", gk: "versions", gl: false, m: "2026-08-25T00:00:00+09:00" }),
  hubIndexFixtureRow({ id: HUB_INDEX_FIXTURE_IDS.disposable, title: "hiddenneedle disposable", r: "disposable" }),
  hubIndexFixtureRow({ id: HUB_INDEX_FIXTURE_IDS.converted, title: "hiddenneedle converted", k: "converted" }),
  hubIndexFixtureRow({ id: treeFixture.a, title: treeFixture.titleA, description: "サンプル 第2回",
    category: treeFixture.category, tags: [treeFixture.tagA, treeFixture.tagB], s: treeFixture.sourceA, m: "2026-12-06T13:00:00+09:00" }),
  hubIndexFixtureRow({ id: treeFixture.b, title: treeFixture.titleB, description: "サンプル 第2回",
    category: treeFixture.category, tags: [treeFixture.tagA], s: treeFixture.sourceB, m: "2026-12-07T13:00:00+09:00",
    gk: "tree-fixture", gn: 2 }),
  hubIndexFixtureRow({ id: treeFixture.c, title: treeFixture.titleC, description: "サンプル 第2回",
    category: treeFixture.category, tags: [treeFixture.tagA, treeFixture.tagB], s: treeFixture.sourceB, m: "2026-11-28T13:00:00+09:00" }),
  hubIndexFixtureRow({ id: treeFixture.version, title: "スライド確認 旧版", tags: ["情報Ⅰ", "SaitamaⅤ"],
    category: treeFixture.category, s: treeFixture.sourceB, m: "2026-10-02T13:00:00+09:00", gk: "tree-fixture", gl: false }),
  ...Array.from({ length: 143 }, (_, index) => {
    const id = (0x800000 + index).toString(16).padStart(12, "0");
    return hubIndexFixtureRow({ id, title: `capneedle result ${String(index).padStart(2, "0")}`, category: "CapCase", prefix: `cap-${index}` });
  })
];
const hubIndexPerfRows = Array.from({ length: 4000 }, (_, index) => {
  const id = (0x1000000 + index).toString(16).padStart(12, "0");
  return hubIndexFixtureRow({ id, title: `perfcommon ${index}`, category: `PerfCase${index % 8}`, prefix: `perf-${index}` });
});
mkdirSync(dirname(HUB_INDEX_SMALL_PATH), { recursive: true });
mkdirSync(dirname(HUB_INDEX_PERF_PATH), { recursive: true });
writeFileSync(HUB_INDEX_SMALL_PATH, JSON.stringify(hubIndexSmallRows), "utf8");
writeFileSync(HUB_INDEX_PERF_PATH, JSON.stringify(hubIndexPerfRows), "utf8");
writeFileSync(SINGLE_VISIT_PATH, "<!doctype html><title>One HTML visit</title>", "utf8");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        this.pending.get(message.id)(message);
        this.pending.delete(message.id);
      }
    };
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (message) => {
        if (message.error) reject(new Error(`${method}: ${message.error.message}`));
        else resolve(message.result);
      });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
      setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`${method}: timeout`));
      }, CDP_COMMAND_TIMEOUT_MS);
    });
  }
}

async function evalIn(cdp, sessionId, expression, retries = 5) {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const result = await cdp.send(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true },
        sessionId
      );
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.text + " " + JSON.stringify(result.exceptionDetails.exception ?? {}));
      }
      return result.result?.value;
    } catch (error) {
      if (attempt === retries - 1) throw error;
      await sleep(500);
    }
  }
}

async function waitFor(fn, timeoutMs = 15000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(intervalMs);
  }
  return null;
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
}

async function attach(cdp, targetId) {
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  await cdp.send("Runtime.enable", {}, sessionId);
  return sessionId;
}

async function createControl(cdp, extensionId) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { targetId } = await cdp.send("Target.createTarget", {
      url: `chrome-extension://${extensionId}/src/dashboard/dashboard.html`
    });
    const sessionId = await attach(cdp, targetId);
    const ready = await waitFor(
      () =>
        evalIn(
          cdp,
          sessionId,
          "location.protocol === 'chrome-extension:' && Boolean(globalThis.chrome?.storage?.local)",
          1
        ),
      4000
    );
    if (ready) return { targetId, sessionId };
    await cdp.send("Target.closeTarget", { targetId });
    await sleep(500);
  }
  throw new Error("extension control page did not become ready");
}

async function openTab(cdp, controlSession, url, active = false) {
  const tab = await evalIn(
    cdp,
    controlSession,
    `chrome.tabs.create({ url: ${JSON.stringify(url)}, active: ${active} }).then((tab) => ({ id: tab.id }))`
  );
  await waitFor(() =>
    evalIn(
      cdp,
      controlSession,
      `chrome.tabs.get(${tab.id}).then((tab) => tab.status === 'complete').catch(() => false)`,
      1
    )
  );
  return tab.id;
}

async function openHub(cdp, control, extensionId, {
  initScript = "",
  nativeScript = localSearchNativeMockScript()
} = {}) {
  void control;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  await cdp.send("Target.activateTarget", { targetId });
  const sessionId = await attach(cdp, targetId);
  await cdp.send("Page.enable", {}, sessionId);
  const combinedInitScript = `${nativeScript}\n${hubTagMockScript()}\n${initScript}`;
  if (combinedInitScript) await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: combinedInitScript }, sessionId);
  await cdp.send("Page.navigate", { url: "chrome://newtab/" }, sessionId);
  const ready = await waitFor(() =>
    evalIn(
      cdp,
      sessionId,
      `document.title === ${JSON.stringify(S.documentTitle)} ? { title: document.title, href: location.href } : null`,
      1
    ),
    15000,
    25
  );
  if (!ready) {
    const { targetInfos } = await cdp.send("Target.getTargets");
    const pages = targetInfos.filter((item) => item.type === "page").map((item) => item.url);
    const state = await evalIn(cdp, sessionId, "({ title: document.title, href: location.href })", 1);
    throw new Error(`new-tab title not found after Page.navigate: extension=${extensionId} state=${JSON.stringify(state)} pages=${JSON.stringify(pages)}`);
  }
  const appReady = await waitFor(() =>
    evalIn(
      cdp,
      sessionId,
      "document.querySelector('[data-testid=\"hub-shell\"]')?.dataset.ready === 'true'",
      1
    ),
    15000,
    25
  );
  if (!appReady) throw new Error("new-tab app did not become ready");
  return { targetId, sessionId };
}

async function findEntry(cdp, controlSession, url) {
  return evalIn(
    cdp,
    controlSession,
    `chrome.storage.local.get(null).then((all) => {
      const pair = Object.entries(all).find(([key, value]) => key.startsWith('entry:') && value?.url === ${JSON.stringify(url)});
      return pair ? { storageKey: pair[0], entry: pair[1] } : null;
    })`,
    1
  );
}

async function waitForEntry(cdp, controlSession, url, predicate = () => true) {
  return waitFor(async () => {
    const found = await findEntry(cdp, controlSession, url);
    return found && predicate(found.entry) ? found : null;
  });
}

function chromeArgs(port) {
  return [
    `--user-data-dir=${PROFILE}`,
    `--load-extension=${DIST}`,
    "--disable-features=DisableLoadExtensionCommandLineSwitch",
    "--disable-extensions-file-access-check",
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-default-browser-check",
    // Never show the test browser on the operator's screen: a headed window
    // covers what they are reading and steals keyboard focus (2026-09-02).
    "--headless=new",
    "--window-size=1440,1000",
    "about:blank"
  ];
}

function fixtureEntry({ id, url, kind = "web", service = "other", group = "fixture", title = id, at = Date.now() }) {
  let path = url;
  try {
    const parsed = new URL(url);
    path = parsed.protocol === "file:" ? parsed.pathname : `${parsed.host}${parsed.pathname}`;
  } catch {
    // Keep the raw fixture URL as its display path.
  }
  return {
    id,
    url,
    path,
    key: url.toLowerCase(),
    title,
    group,
    firstSeenAt: at - 1000,
    lastSeenAt: at,
    visitCount: 2,
    pinned: false,
    archived: false,
    missing: false,
    missingCheckedAt: at,
    source: "import",
    kind,
    service,
    later: false,
    laterAt: null
  };
}

function entryRecord(entries) {
  return Object.fromEntries(entries.map((entry) => [`entry:${entry.id}`, entry]));
}

function stableStringify(value) {
  const normalize = (item) => {
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === "object") {
      return Object.fromEntries(Object.keys(item).sort().map((key) => [key, normalize(item[key])]));
    }
    return item;
  };
  return JSON.stringify(normalize(value));
}

async function closeHubTargets(cdp) {
  const { targetInfos } = await cdp.send("Target.getTargets");
  const closing = [];
  for (const target of targetInfos) {
    if (target.type === "page" && target.url.includes("/src/newtab/index.html")) {
      closing.push(target.targetId);
      await cdp.send("Target.closeTarget", { targetId: target.targetId });
    }
  }
  if (!closing.length) return;
  const closed = await waitFor(async () => {
    const current = await cdp.send("Target.getTargets");
    return closing.every((targetId) => !current.targetInfos.some((target) => target.targetId === targetId));
  }, 5000);
  if (!closed) throw new Error(`new-tab targets did not close: ${closing.join(",")}`);
}

async function resetHubFixture(cdp, controlSession, { clearRules = false, closeTabs = true } = {}) {
  await closeHubTargets(cdp);
  await evalIn(
    cdp,
    controlSession,
    `(async () => {
      localStorage.removeItem('tabhub:layout');
      const all = await chrome.storage.local.get(null);
      const keys = Object.keys(all).filter((key) => key.startsWith('entry:') || key.startsWith('excerpt:') || key.startsWith('excerpt2:') || key.startsWith('closeset:') || key.startsWith('tabset:') || key === 'index:newtab' || key === 'index:panel' || key === ${JSON.stringify(HUB_INDEX_CACHE_KEY)}${clearRules ? " || key === 'serviceRules'" : ""});
      if (keys.length) await chrome.storage.local.remove(keys);
      const settingsGot = await chrome.storage.local.get('settings');
      const settings = settingsGot.settings && typeof settingsGot.settings === 'object' ? settingsGot.settings : {};
      await chrome.storage.local.set({ settings: { ...settings, kindScope: 'all' } });
      ${closeTabs ? "const current = await chrome.tabs.getCurrent(); const tabs = await chrome.tabs.query({}); const ids = tabs.filter((tab) => tab.id !== current.id && !tab.url?.startsWith('chrome://')).map((tab) => tab.id); if (ids.length) await chrome.tabs.remove(ids);" : ""}
      return true;
    })()`
  );
}

async function setSearchQuery(cdp, sessionId, value) {
  return evalIn(
    cdp,
    sessionId,
    `(() => {
      const input = document.querySelector('[data-testid="hub-search"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return input.value;
    })()`,
    1
  );
}

async function setTabstripScope(cdp, sessionId, value) {
  return evalIn(
    cdp,
    sessionId,
    `(() => {
      const select = document.querySelector('[data-testid="tabstrip-scope"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(select, ${JSON.stringify(value)});
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return select.value;
    })()`,
    1
  );
}

function hubIndexSpyScript(urls) {
  return `(() => {
    const watched = new Set(${JSON.stringify(urls)});
    const nativeFetch = globalThis.fetch.bind(globalThis);
    globalThis.__hubIndexFetches = [];
    globalThis.__hubIndexErrors = [];
    globalThis.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (!watched.has(url)) return nativeFetch(input, init);
      const call = { url, at: performance.now(), settled: false };
      globalThis.__hubIndexFetches.push(call);
      return nativeFetch(input, init).then(
        (response) => { call.settled = true; return response; },
        (error) => { call.settled = true; call.error = String(error); throw error; }
      );
    };
    addEventListener('error', (event) => globalThis.__hubIndexErrors.push(String(event.error ?? event.message)));
    addEventListener('unhandledrejection', (event) => globalThis.__hubIndexErrors.push(String(event.reason)));
  })();`;
}

function localSearchNativeMockScript(input = {}) {
  const scenario = {
    engineState: "ready",
    disconnect: false,
    helloDelayMs: 0,
    cancelDelayMs: 0,
    queries: {},
    actStateByNeedle: {},
    defaultActState: "revealed",
    ...input
  };
  return `(() => {
    if (!globalThis.chrome?.runtime) return;
    const scenario = ${JSON.stringify(scenario)};
    const state = globalThis.__localNative = {
      installed: false,
      hostNames: [],
      sent: [],
      responses: [],
      connections: 0,
      errors: []
    };
    const clone = (value) => JSON.parse(JSON.stringify(value));
    const createEvent = () => {
      const listeners = new Set();
      return {
        addListener(listener) { listeners.add(listener); },
        removeListener(listener) { listeners.delete(listener); },
        dispatch(value) { for (const listener of [...listeners]) listener(value); }
      };
    };
    const respond = (port, message, delay = 0) => setTimeout(() => {
      state.responses.push(clone(message));
      port.onMessage.dispatch(message);
    }, delay);
    const disconnectUnavailable = (port) => {
      const runtime = chrome.runtime;
      const previous = Object.getOwnPropertyDescriptor(runtime, 'lastError');
      try {
        Object.defineProperty(runtime, 'lastError', {
          configurable: true,
          value: { message: 'Specified native messaging host not found.' }
        });
        port.onDisconnect.dispatch(port);
      } catch (error) {
        state.errors.push(String(error));
        port.onDisconnect.dispatch(port);
      } finally {
        try {
          if (previous) Object.defineProperty(runtime, 'lastError', previous);
          else delete runtime.lastError;
        } catch (error) {
          state.errors.push(String(error));
        }
      }
    };
    const fakeConnectNative = (hostName) => {
      state.hostNames.push(hostName);
      state.connections += 1;
      const port = {
        name: hostName,
        onMessage: createEvent(),
        onDisconnect: createEvent(),
        disconnect() { port.onDisconnect.dispatch(port); },
        postMessage(message) {
          state.sent.push({ ...clone(message), at: performance.now() });
          if (message.op === 'hello') {
            if (scenario.disconnect) {
              setTimeout(() => disconnectUnavailable(port), scenario.helloDelayMs ?? 0);
            } else {
              respond(port, {
                requestId: message.requestId,
                ok: true,
                op: 'hello',
                protocol: 1,
                hostVersion: 'e2e',
                engine: { state: scenario.engineState }
              }, scenario.helloDelayMs ?? 0);
            }
            return;
          }
          if (message.op === 'cancel') {
            respond(port, { requestId: message.requestId, ok: true, op: 'cancel', cancelled: true }, scenario.cancelDelayMs ?? 0);
            return;
          }
          const definition = scenario.queries[message.query] ?? { pages: [[]], total: 0 };
          const delay = message.cursor
            ? (definition.moreDelayMs ?? definition.delayMs ?? 0)
            : (definition.delayMs ?? 0);
          if (message.op === 'search') {
            if (definition.errorState) {
              respond(port, { requestId: message.requestId, ok: false, op: 'search', state: definition.errorState }, delay);
              return;
            }
            const pageIndex = message.cursor ? Math.floor(Number(message.cursor) / 20) : 0;
            const pages = definition.pages ?? [[]];
            respond(port, {
              requestId: message.requestId,
              ok: true,
              op: 'search',
              results: pages[pageIndex] ?? [],
              nextCursor: pageIndex + 1 < pages.length ? String((pageIndex + 1) * 20) : null
            }, delay);
            return;
          }
          if (message.op === 'count') {
            if (definition.errorState) {
              respond(port, { requestId: message.requestId, ok: false, op: 'count', state: definition.errorState }, delay);
            } else {
              respond(port, {
                requestId: message.requestId,
                ok: true,
                op: 'count',
                total: { kind: 'exact', value: definition.total ?? 0 }
              }, delay);
            }
            return;
          }
          if (message.op === 'act') {
            const target = String(message.path ?? message.resultId ?? '');
            const pair = Object.entries(scenario.actStateByNeedle).find(([needle]) => target.includes(needle));
            const fallback = message.action === 'open' ? 'opened' : scenario.defaultActState;
            const actState = pair?.[1] ?? fallback;
            respond(port, {
              requestId: message.requestId,
              ok: actState === 'revealed' || actState === 'opened',
              op: 'act',
              action: message.action,
              state: actState
            });
          }
        }
      };
      return port;
    };
    try {
      Object.defineProperty(chrome.runtime, 'connectNative', {
        configurable: true,
        writable: true,
        value: fakeConnectNative
      });
      state.installed = chrome.runtime.connectNative === fakeConnectNative;
      if (!state.installed) state.errors.push('connectNative replacement did not stick');
    } catch (error) {
      state.errors.push(String(error));
    }
  })();`;
}

async function hoverEntry(cdp, sessionId, entryId) {
  const point = await waitFor(() =>
    evalIn(
      cdp,
      sessionId,
      `(() => {
        const rect = document.querySelector('[data-entry-id=${JSON.stringify(entryId)}]')?.getBoundingClientRect();
        return rect?.width > 0 && rect?.height > 0 ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
      })()`,
      1
    )
  );
  if (!point) return false;
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y }, sessionId);
  return true;
}

async function leaveHubRows(cdp, sessionId) {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 }, sessionId);
}

async function stopProcessTree(process) {
  await new Promise((resolve) => {
    const killer = spawn("taskkill", ["/F", "/T", "/PID", String(process.pid)], { stdio: "ignore" });
    killer.on("exit", resolve);
    killer.on("error", resolve);
  });
  if (process.exitCode == null) process.kill();
  await sleep(600);
}

// The tab-close tests need loaded pages. Keep those fixtures independent of the network.
const tabFixtureServer = createServer((_request, response) => {
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  response.end("<!doctype html><title>Tab operation fixture</title>");
});

const chrome = spawn(
  CHROME,
  chromeArgs(PORT),
  { stdio: "ignore" }
);

try {
  await new Promise((resolve, reject) => {
    tabFixtureServer.once("error", reject);
    tabFixtureServer.listen(0, "127.0.0.1", resolve);
  });
  const tabFixtureOrigin = `http://127.0.0.1:${tabFixtureServer.address().port}`;
  let wsUrl = "";
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      wsUrl = (await response.json()).webSocketDebuggerUrl;
      if (wsUrl) break;
    } catch {
      // Chrome is still starting.
    }
    await sleep(500);
  }
  if (!wsUrl) throw new Error("Chrome debug endpoint not reachable");

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const cdp = new CDP(ws);

  const swTarget = await waitFor(async () => {
    const { targetInfos } = await cdp.send("Target.getTargets");
    return targetInfos.find(
      (target) => target.type === "service_worker" && target.url.includes("service-worker-loader")
    );
  });
  check("extension SW loaded", Boolean(swTarget), swTarget?.url ?? "not found");
  if (!swTarget) throw new Error("extension not loaded");

  const extensionId = new URL(swTarget.url).host;
  let control = await createControl(cdp, extensionId);
  const manifestVersion = await evalIn(cdp, control.sessionId, "chrome.runtime.getManifest().version");
  await evalIn(
    cdp,
    control.sessionId,
    `(async () => {
      const tabs = await chrome.tabs.query({});
      const removable = tabs.filter((tab) => tab.url !== location.href && !tab.url?.startsWith('chrome://')).map((tab) => tab.id);
      if (removable.length) await chrome.tabs.remove(removable);
      await chrome.storage.local.clear();
      await chrome.storage.session.clear();
      await chrome.storage.local.set({
        [${JSON.stringify(HUB_INDEX_SETTINGS_KEY)}]: { sourceUrl: ${JSON.stringify(HUB_INDEX_SMALL_URL)} }
      });
      return true;
    })()`
  );

  const { targetId: panelTargetId } = await cdp.send("Target.createTarget", {
    url: `chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`
  });
  const panelSession = await attach(cdp, panelTargetId);
  const reportState = await waitFor(() =>
    evalIn(
      cdp,
      panelSession,
      `(() => {
        const buttons = [...document.querySelectorAll('button')];
        const body = document.querySelector('[class*="tabBody"]');
        return buttons.length >= 2 && body?.childElementCount
          ? { labels: buttons.slice(0, 2).map((button) => button.textContent.trim()), active: buttons[0].className }
          : null;
      })()`,
      1
    )
  );
  const editorState = await evalIn(
    cdp,
    panelSession,
    `(async () => {
      const buttons = [...document.querySelectorAll('button')];
      buttons[1].click();
      await new Promise((resolve) => setTimeout(resolve, 100));
      return {
        title: document.querySelector('h1')?.textContent,
        active: [...document.querySelectorAll('button')][1]?.className
      };
    })()`
  );
  const reportReturn = await evalIn(
    cdp,
    panelSession,
    `(async () => {
      const buttons = [...document.querySelectorAll('button')];
      buttons[0].click();
      await new Promise((resolve) => setTimeout(resolve, 100));
      return {
        hasBody: Boolean(document.querySelector('[class*="tabBody"]')?.childElementCount),
        active: [...document.querySelectorAll('button')][0]?.className
      };
    })()`
  );
  check(
    "existing side-panel report and editor tabs",
    reportState?.labels?.length === 2 &&
      reportState.active.includes("tabActive") &&
      editorState?.title === "HTML Editor" &&
      editorState.active.includes("tabActive") &&
      reportReturn?.hasBody === true &&
      reportReturn.active.includes("tabActive"),
    `labels=${JSON.stringify(reportState?.labels)} editor=${editorState?.title} reportBack=${reportReturn?.hasBody}`
  );
  await cdp.send("Target.closeTarget", { targetId: panelTargetId });

  let hub = await openHub(cdp, control, extensionId);
  const hubState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `document.title === ${JSON.stringify(S.documentTitle)} ? {
        title: document.title,
        url: location.href,
        focused: document.hasFocus(),
        activeTestId: document.activeElement?.dataset?.testid ?? null
      } : null`,
      1
    )
  );
  check(
    "a. newtab override title",
    hubState?.title === S.documentTitle,
    JSON.stringify(hubState)
  );
  check(
    "a. page-side focus behavior recorded",
    Boolean(hubState),
    `focused=${hubState?.focused} active=${hubState?.activeTestId}`
  );

  const firstTab = await openTab(cdp, control.sessionId, REPEAT_URL);
  const firstVisit = await waitForEntry(cdp, control.sessionId, REPEAT_URL, (entry) => entry.visitCount === 1);
  const firstIndex = await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.get('index:newtab').then((got) => got['index:newtab'] ?? [])`
  );
  check(
    "b. one web visit is not listed",
    firstVisit?.entry.visitCount === 1 && !firstIndex.some((entry) => entry.id === firstVisit.entry.id),
    `visit=${firstVisit?.entry.visitCount} listed=${firstIndex.some((entry) => entry.id === firstVisit?.entry.id)}`
  );
  await evalIn(cdp, control.sessionId, `chrome.tabs.remove(${firstTab})`);

  const secondTab = await openTab(cdp, control.sessionId, REPEAT_URL);
  const secondVisit = await waitForEntry(cdp, control.sessionId, REPEAT_URL, (entry) => entry.visitCount === 2);
  const secondIndex = await waitFor(() =>
    evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.get('index:newtab').then((got) =>
        (got['index:newtab'] ?? []).some((entry) => entry.id === ${JSON.stringify(secondVisit?.entry.id)})
      )`,
      1
    )
  );
  await evalIn(cdp, control.sessionId, `chrome.tabs.remove(${secondTab})`);
  const listedInHub = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `Boolean(document.querySelector('[data-entry-id=${JSON.stringify(secondVisit?.entry.id)}]'))`,
      1
    )
  );
  check(
    "b. second visit is listed",
    secondVisit?.entry.visitCount === 2 && Boolean(secondIndex) && Boolean(listedInHub),
    `visit=${secondVisit?.entry.visitCount} index=${Boolean(secondIndex)} dom=${Boolean(listedInHub)}`
  );

  const oldAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
  await evalIn(
    cdp,
    control.sessionId,
    `(async () => {
      const got = await chrome.storage.local.get(${JSON.stringify(secondVisit.storageKey)});
      await chrome.storage.local.set({
        [${JSON.stringify(secondVisit.storageKey)}]: { ...got[${JSON.stringify(secondVisit.storageKey)}], lastSeenAt: ${oldAt}, pinned: false }
      });
      await chrome.storage.local.remove('index:newtab');
      return true;
    })()`
  );
  hub = await openHub(cdp, control, extensionId);
  const silentMissing = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `chrome.storage.local.get('index:newtab').then((got) => Array.isArray(got['index:newtab']))`,
      1
    )
  );
  const silentVisible = await evalIn(
    cdp,
    hub.sessionId,
    `Boolean(document.querySelector('[data-entry-id=${JSON.stringify(secondVisit.entry.id)}]'))`
  );
  check(
    "c. eight-day entry is silent",
    Boolean(silentMissing) && silentVisible === false,
    `rebuilt=${Boolean(silentMissing)} visible=${silentVisible}`
  );

  await evalIn(
    cdp,
    control.sessionId,
    `(async () => {
      const got = await chrome.storage.local.get(${JSON.stringify(secondVisit.storageKey)});
      await chrome.storage.local.set({
        [${JSON.stringify(secondVisit.storageKey)}]: { ...got[${JSON.stringify(secondVisit.storageKey)}], pinned: true }
      });
      await chrome.storage.local.remove('index:newtab');
      return true;
    })()`
  );
  hub = await openHub(cdp, control, extensionId);
  const pinnedVisible = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `Boolean(document.querySelector('[data-entry-id=${JSON.stringify(secondVisit.entry.id)}]'))`,
      1
    )
  );
  check("c. pinned eight-day entry remains", Boolean(pinnedVisible), `visible=${Boolean(pinnedVisible)}`);

  const laterUrl = `https://example.com/?hub-later=${Date.now()}`;
  const laterTab = await openTab(cdp, control.sessionId, laterUrl);
  const laterEntry = await waitForEntry(cdp, control.sessionId, laterUrl, (entry) => entry.visitCount === 1);
  const laterButton = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `document.querySelector('[data-testid=${JSON.stringify(`later-${laterEntry?.entry.id}`)}]')?.click() || true`,
      1
    )
  );
  const movedLater = await waitFor(async () => {
    const found = await findEntry(cdp, control.sessionId, laterUrl);
    const tabGone = await evalIn(
      cdp,
      control.sessionId,
      `chrome.tabs.get(${laterTab}).then(() => false).catch(() => true)`,
      1
    );
    const undo = await evalIn(cdp, control.sessionId, "chrome.storage.local.get('undo:lastClosed').then((got) => got['undo:lastClosed'])", 1);
    return found?.entry.later === true && typeof found.entry.laterAt === "number" && tabGone && undo?.urls?.[0] === laterUrl
      ? { found, undo }
      : null;
  });
  const laterRow = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `Boolean(document.querySelector('[data-testid=${JSON.stringify(`row-later-${laterEntry?.entry.id}`)}]'))`,
      1
    )
  );
  check(
    "d. Later closes tab and stores undo",
    Boolean(laterButton) && Boolean(movedLater) && Boolean(laterRow),
    `closed=${Boolean(movedLater)} band=${Boolean(laterRow)} undo=${Boolean(movedLater?.undo)}`
  );

  await evalIn(
    cdp,
    hub.sessionId,
    `document.querySelector('[data-testid=${JSON.stringify(`row-later-${laterEntry.entry.id}`)}]').click()`
  );
  const restoredLater = await waitFor(async () => {
    const found = await findEntry(cdp, control.sessionId, laterUrl);
    const tabs = await evalIn(
      cdp,
      control.sessionId,
      `chrome.tabs.query({ url: ${JSON.stringify(laterUrl)} }).then((tabs) => tabs.map((tab) => tab.id))`,
      1
    );
    return found?.entry.later === false && found.entry.laterAt === null && tabs.length ? { found, tabs } : null;
  });
  check(
    "d. Later row restores tab and clears flag",
    Boolean(restoredLater),
    `tabs=${restoredLater?.tabs?.length ?? 0} later=${restoredLater?.found?.entry.later}`
  );

  const htmlTab = await openTab(cdp, control.sessionId, FILE_HTML);
  const pdfTab = await openTab(cdp, control.sessionId, PDF_URL);
  const webTab = await openTab(cdp, control.sessionId, WEB_URL);
  const chromeTab = await openTab(cdp, control.sessionId, "chrome://version/");
  const kinds = await waitFor(async () => {
    const [html, pdf, web] = await Promise.all([
      findEntry(cdp, control.sessionId, FILE_HTML),
      findEntry(cdp, control.sessionId, PDF_URL),
      findEntry(cdp, control.sessionId, WEB_URL)
    ]);
    return html && pdf && web ? { html: html.entry.kind, pdf: pdf.entry.kind, web: web.entry.kind } : null;
  }, 20000);
  const chromeRecorded = await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.get(null).then((all) => Object.values(all).some((value) => value?.url?.startsWith('chrome://version')))`
  );
  check(
    "e. target kinds and ignored scheme",
    kinds?.html === "html" && kinds.pdf === "pdf" && kinds.web === "web" && chromeRecorded === false,
    `${JSON.stringify(kinds)} chromeRecorded=${chromeRecorded}`
  );
  await evalIn(cdp, control.sessionId, `chrome.tabs.remove(${chromeTab})`);

  const legacyKey = "entry:legacy-e2e";
  const legacy = {
    id: "legacy-e2e",
    url: FILE_HTML,
    path: "C:/Users/miyaz/html-editor-extension/src/newtab/index.html",
    key: "c:/users/miyaz/html-editor-extension/src/newtab/index.html",
    title: "legacy-e2e",
    group: "legacy-e2e",
    firstSeenAt: 1,
    lastSeenAt: 2,
    visitCount: 2,
    pinned: false,
    archived: false,
    missing: null,
    missingCheckedAt: null,
    source: "import"
  };
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({ meta: { schemaVersion: 1, backfillDoneAt: null }, ${JSON.stringify(legacyKey)}: ${JSON.stringify(legacy)} })`
  );
  await openHub(cdp, control, extensionId);
  const migratedOnce = await waitFor(() =>
    evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.get(['meta', ${JSON.stringify(legacyKey)}]).then((got) => {
        const entry = got[${JSON.stringify(legacyKey)}];
        return got.meta?.schemaVersion === 3 && entry?.kind === 'html' && entry?.service === 'other' && entry?.later === false && entry?.laterAt === null
          ? { meta: got.meta, entry }
          : null;
      })`,
      1
    )
  );
  check(
    "f. schema v1 migrates to v3",
    Boolean(migratedOnce),
    `schema=${migratedOnce?.meta?.schemaVersion} kind=${migratedOnce?.entry?.kind}`
  );

  const countBeforeSecondRun = await evalIn(
    cdp,
    control.sessionId,
    "chrome.storage.local.get(null).then((all) => Object.keys(all).filter((key) => key.startsWith('entry:')).length)"
  );
  await openHub(cdp, control, extensionId);
  const migratedTwice = await waitFor(() =>
    evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.get(['meta', ${JSON.stringify(legacyKey)}]).then((got) => ({ meta: got.meta, entry: got[${JSON.stringify(legacyKey)}] }))`,
      1
    )
  );
  const countAfterSecondRun = await evalIn(
    cdp,
    control.sessionId,
    "chrome.storage.local.get(null).then((all) => Object.keys(all).filter((key) => key.startsWith('entry:')).length)"
  );
  check(
    "f. schema migration is idempotent",
    migratedTwice?.meta?.schemaVersion === 3 &&
      migratedTwice.entry?.kind === "html" &&
      migratedTwice.entry?.service === "other" &&
      migratedTwice.entry?.later === false &&
      migratedTwice.entry?.laterAt === null &&
      countAfterSecondRun === countBeforeSecondRun,
    `before=${countBeforeSecondRun} after=${countAfterSecondRun}`
  );

  await evalIn(
    cdp,
    hub.sessionId,
    `document.querySelector('[data-testid="kind-tab-web"]').click()`,
    1
  );
  const webFilter = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const selected = document.querySelector('[data-testid="kind-tab-web"]')?.getAttribute('aria-selected') === 'true';
        const rows = [...document.querySelectorAll('.hub-row')];
        return selected && rows.length > 0
          ? {
              total: rows.length,
              web: rows.filter((row) => row.dataset.kind === 'web').length,
              html: rows.filter((row) => row.dataset.kind === 'html').length,
              pdf: rows.filter((row) => row.dataset.kind === 'pdf').length
            }
          : null;
      })()`,
      1
    )
  );
  check(
    "g. kind tab keeps only matching rows in DOM",
    webFilter?.total > 0 && webFilter.web === webFilter.total && webFilter.html === 0 && webFilter.pdf === 0,
    JSON.stringify(webFilter)
  );

  const openCountBeforeCollapse = await evalIn(
    cdp,
    hub.sessionId,
    `Number(document.querySelector('[data-testid="band-count-open"]')?.textContent ?? -1)`,
    1
  );
  await evalIn(
    cdp,
    hub.sessionId,
    `document.querySelector('[data-testid="band-toggle-open"]').click()`,
    1
  );
  const collapsedBand = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const band = document.querySelector('[data-testid="band-open"]');
        const count = Number(document.querySelector('[data-testid="band-count-open"]')?.textContent ?? -1);
        return band?.dataset.collapsed === 'true' && !document.querySelector('[data-testid="band-rows-open"]')
          ? { before: ${openCountBeforeCollapse}, count, header: Boolean(document.querySelector('[data-testid="band-toggle-open"]')) }
          : null;
      })()`,
      1
    )
  );
  check(
    "h. band collapse keeps heading and count",
    collapsedBand?.header === true && collapsedBand.before >= 0 && collapsedBand.count === collapsedBand.before,
    JSON.stringify(collapsedBand)
  );

  const hubTabId = await evalIn(cdp, hub.sessionId, "chrome.tabs.getCurrent().then((tab) => tab.id)", 1);
  const collapseActionReady = await waitFor(() =>
    evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="tabstrip-collapse"]')?.disabled === false`, 1)
  );
  await evalIn(
    cdp,
    hub.sessionId,
    `document.querySelector('[data-testid="tabstrip-collapse"]')?.click()`,
    1
  );
  const collapsedGroups = await waitFor(() =>
    evalIn(
      cdp,
      control.sessionId,
      `(async () => {
        const fixture = await Promise.all([${webTab}, ${htmlTab}, ${pdfTab}].map((id) => chrome.tabs.get(id)));
        const hubTab = await chrome.tabs.get(${hubTabId});
        if (fixture.some((tab) => tab.groupId < 0)) return null;
        const groups = await Promise.all(fixture.map((tab) => chrome.tabGroups.get(tab.groupId)));
        return groups.every((group) => group.collapsed)
          ? {
              hubGroupId: hubTab.groupId,
              groups: groups.map((group) => ({ title: group.title, color: group.color, collapsed: group.collapsed }))
            }
          : null;
      })()`,
      1
    )
  );
  const expectedGroups = [
    { title: "Hub · Web", color: "blue" },
    { title: "Hub · HTML", color: "green" },
    { title: "Hub · PDF", color: "red" }
  ];
  check(
    "i. collapse groups tabs by kind and excludes hub",
    Boolean(collapseActionReady) && collapsedGroups?.hubGroupId < 0 &&
      expectedGroups.every((expected, index) =>
        collapsedGroups.groups[index]?.title === expected.title &&
        collapsedGroups.groups[index]?.color === expected.color &&
        collapsedGroups.groups[index]?.collapsed === true
      ),
    JSON.stringify(collapsedGroups)
  );

  const expandActionReady = await waitFor(() =>
    evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="tabstrip-expand"]')?.disabled === false`, 1)
  );
  await evalIn(
    cdp,
    hub.sessionId,
    `document.querySelector('[data-testid="tabstrip-expand"]')?.click()`,
    1
  );
  const expandedGroups = await waitFor(() =>
    evalIn(
      cdp,
      control.sessionId,
      `(async () => {
        const fixture = await Promise.all([${webTab}, ${htmlTab}, ${pdfTab}].map((id) => chrome.tabs.get(id)));
        if (fixture.some((tab) => tab.groupId < 0)) return null;
        const groups = await Promise.all(fixture.map((tab) => chrome.tabGroups.get(tab.groupId)));
        return groups.every((group) => !group.collapsed)
          ? groups.map((group) => ({ title: group.title, collapsed: group.collapsed }))
          : null;
      })()`,
      1
    )
  );
  check(
    "j. expand reopens kind groups",
    Boolean(expandActionReady) && expandedGroups?.length === 3 && expandedGroups.every((group) => group.collapsed === false),
    JSON.stringify(expandedGroups)
  );

  const layoutStored = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const value = JSON.parse(localStorage.getItem('tabhub:layout') ?? 'null');
        return value?.kind === 'web' && value?.collapsedBands?.includes('open') ? value : null;
      })()`,
      1
    )
  );
  await cdp.send("Target.closeTarget", { targetId: hub.targetId });
  hub = await openHub(cdp, control, extensionId);
  const restoredLayout = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const selected = document.querySelector('[data-testid="kind-tab-web"]')?.getAttribute('aria-selected') === 'true';
        const band = document.querySelector('[data-testid="band-open"]');
        const count = Number(document.querySelector('[data-testid="band-count-open"]')?.textContent ?? -1);
        return selected && band?.dataset.collapsed === 'true' && !document.querySelector('[data-testid="band-rows-open"]')
          ? { selected, collapsed: true, count }
          : null;
      })()`,
      1
    )
  );
  check(
    "k. kind and band layout persist across reopen",
    Boolean(layoutStored) && restoredLayout?.selected === true && restoredLayout.collapsed === true && restoredLayout.count >= 0,
    `stored=${JSON.stringify(layoutStored)} restored=${JSON.stringify(restoredLayout)}`
  );

  await cdp.send("Target.closeTarget", { targetId: hub.targetId });
  const bookmarkUrl = `https://example.com/?hub-bookmark=${Date.now()}`;
  const directBookmarkUrl = `https://example.com/?hub-direct-bookmark=${Date.now()}`;
  const bookmarkFixture = await evalIn(
    cdp,
    control.sessionId,
    `(async () => {
      const [root] = await chrome.bookmarks.getTree();
      const bar = root.children?.find((node) => node.id === '1') ?? root.children?.find((node) => !node.url);
      if (!bar) throw new Error('bookmark bar not found');
      const folder = await chrome.bookmarks.create({ parentId: bar.id, title: 'Hub E2E Folder' });
      const link = await chrome.bookmarks.create({ parentId: folder.id, title: 'Hub Bookmark Search Result', url: ${JSON.stringify(bookmarkUrl)} });
      const direct = await chrome.bookmarks.create({ parentId: bar.id, title: 'Hub Direct Bookmark', url: ${JSON.stringify(directBookmarkUrl)} });
      return { folderId: folder.id, linkId: link.id, directId: direct.id };
    })()`
  );
  await sleep(800);
  const entryCountBeforeBookmarks = await evalIn(
    cdp,
    control.sessionId,
    "chrome.storage.local.get(null).then((all) => Object.keys(all).filter((key) => key.startsWith('entry:')).length)"
  );

  hub = await openHub(cdp, control, extensionId);
  const bookmarkStripState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const strip = document.querySelector('[data-testid="bookmark-strip"]');
        const folder = document.querySelector('[data-testid=${JSON.stringify(`bookmark-folder-${bookmarkFixture.folderId}`)}]');
        const direct = document.querySelector('[data-testid=${JSON.stringify(`bookmark-direct-${bookmarkFixture.directId}`)}]');
        return strip && folder && direct ? { folder: folder.textContent.trim(), direct: direct.textContent.trim() } : null;
      })()`,
      1
    )
  );
  await sleep(500);
  const entryCountAfterStrip = await evalIn(
    cdp,
    control.sessionId,
    "chrome.storage.local.get(null).then((all) => Object.keys(all).filter((key) => key.startsWith('entry:')).length)"
  );
  check(
    "l. bookmark create renders strip chips",
    bookmarkStripState?.folder.includes("Hub E2E Folder") && bookmarkStripState?.direct.includes("Hub Direct Bookmark"),
    JSON.stringify(bookmarkStripState)
  );

  await evalIn(
    cdp,
    hub.sessionId,
    `document.querySelector('[data-testid=${JSON.stringify(`bookmark-folder-${bookmarkFixture.folderId}`)}]').click()`,
    1
  );
  const bookmarkDropdown = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const menu = document.querySelector('[data-testid="bookmark-dropdown"]');
        const link = document.querySelector('[data-testid=${JSON.stringify(`bookmark-item-link-${bookmarkFixture.linkId}`)}]');
        return menu && link ? { title: link.textContent.trim() } : null;
      })()`,
      1
    )
  );
  await sleep(500);
  const entryCountAfterFolder = await evalIn(
    cdp,
    control.sessionId,
    "chrome.storage.local.get(null).then((all) => Object.keys(all).filter((key) => key.startsWith('entry:')).length)"
  );
  await evalIn(
    cdp,
    hub.sessionId,
    "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))",
    1
  );
  const dropdownClosed = await waitFor(() =>
    evalIn(cdp, hub.sessionId, "!document.querySelector('[data-testid=\"bookmark-dropdown\"]')", 1)
  );
  check(
    "m. folder dropdown renders link and Escape closes",
    bookmarkDropdown?.title === "Hub Bookmark Search Result" && Boolean(dropdownClosed),
    `link=${bookmarkDropdown?.title} closed=${Boolean(dropdownClosed)}`
  );
  await evalIn(
    cdp,
    hub.sessionId,
    `document.querySelector('[data-testid=${JSON.stringify(`bookmark-folder-${bookmarkFixture.folderId}`)}]').click()`,
    1
  );
  await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `Boolean(document.querySelector('[data-testid=${JSON.stringify(`bookmark-item-link-${bookmarkFixture.linkId}`)}]'))`,
      1
    )
  );
  await evalIn(
    cdp,
    hub.sessionId,
    `document.querySelector('[data-testid=${JSON.stringify(`bookmark-item-link-${bookmarkFixture.linkId}`)}]').click()`,
    1
  );
  const openedBookmarkTabs = await waitFor(() =>
    evalIn(
      cdp,
      control.sessionId,
      `chrome.tabs.query({ url: ${JSON.stringify(bookmarkUrl)} }).then((tabs) => tabs.length ? tabs.map((tab) => tab.id) : null)`,
      1
    )
  );
  check(
    "n. bookmark dropdown link opens a new tab",
    openedBookmarkTabs?.length > 0,
    `tabs=${openedBookmarkTabs?.length ?? 0} url=${bookmarkUrl}`
  );

  await evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const input = document.querySelector('[data-testid="hub-search"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'Hub Bookmark Search Result');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`,
    1
  );
  const bookmarkSearchBand = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const band = document.querySelector('[data-testid="band-bookmarks"]');
        const row = document.querySelector('[data-testid=${JSON.stringify(`bookmark-search-${bookmarkFixture.linkId}`)}]');
        const recent = document.querySelector('[data-testid="band-recent"]');
        const later = document.querySelector('[data-testid="band-later"]');
        return band && row && recent && later
          ? {
              count: Number(document.querySelector('[data-testid="band-count-bookmarks"]')?.textContent),
              afterRecent: Boolean(recent.compareDocumentPosition(band) & Node.DOCUMENT_POSITION_FOLLOWING),
              beforeLater: Boolean(band.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING),
              actions: row.querySelectorAll('.row-actions').length,
              heading: document.querySelector('[data-testid="band-toggle-bookmarks"]')?.textContent.trim(),
              mark: row.querySelector('.bookmark-result-mark')?.textContent
            }
          : null;
      })()`,
      1
    )
  );
  await evalIn(
    cdp,
    hub.sessionId,
    "document.querySelector('[data-testid=\"band-toggle-bookmarks\"]')?.click()",
    1
  );
  const bookmarkBandCollapsed = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `document.querySelector('[data-testid="band-bookmarks"]')?.dataset.collapsed === 'true' && !document.querySelector('[data-testid="band-rows-bookmarks"]')`,
      1
    )
  );
  await evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const input = document.querySelector('[data-testid="hub-search"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`,
    1
  );
  const bookmarkBandAbsent = await waitFor(() =>
    evalIn(cdp, hub.sessionId, "!document.querySelector('[data-testid=\"band-bookmarks\"]')", 1)
  );
  check(
    "o. search shows an independent collapsible bookmark band",
    bookmarkSearchBand?.count === 1 &&
      bookmarkSearchBand.afterRecent === true &&
      bookmarkSearchBand.beforeLater === true &&
      bookmarkSearchBand.actions === 0 &&
      bookmarkSearchBand.heading.includes("⭐") &&
      bookmarkSearchBand.heading.includes(S.bookmarks.band) &&
      bookmarkSearchBand.mark === "⭐" &&
      Boolean(bookmarkBandCollapsed) &&
      Boolean(bookmarkBandAbsent),
    `state=${JSON.stringify(bookmarkSearchBand)} collapsed=${Boolean(bookmarkBandCollapsed)} absent=${Boolean(bookmarkBandAbsent)}`
  );
  check(
    "p. bookmark reads do not mutate ledger entries",
    entryCountAfterStrip === entryCountBeforeBookmarks && entryCountAfterFolder === entryCountBeforeBookmarks,
    `before=${entryCountBeforeBookmarks} strip=${entryCountAfterStrip} folder=${entryCountAfterFolder}`
  );

  await resetHubFixture(cdp, control.sessionId);
  const classificationCases = [
    ["r-sheet", "https://docs.google.com/spreadsheets/d/x", "web", "sheet"],
    ["r-doc", "https://docs.google.com/document/d/x", "web", "doc"],
    ["r-drive", "https://drive.google.com/drive/folders/x", "web", "drive"],
    ["r-ai", "https://claude.ai/chat", "web", "ai"],
    ["r-dev", "https://github.com/a/b", "web", "dev"],
    ["r-not-dev", "https://notgithub.com/", "web", "other"],
    ["r-gov", "https://www.mext.go.jp/a", "web", "gov"],
    ["u-html", FILE_HTML, "html", "other"],
    ["u-pdf", PDF_URL, "pdf", "other"]
  ];
  const migrationEntries = classificationCases.map(([id, url, kind]) => {
    const entry = fixtureEntry({ id, url, kind });
    delete entry.service;
    return entry;
  });
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({ meta: { schemaVersion: 2, backfillDoneAt: null }, ...${JSON.stringify(entryRecord(migrationEntries))} })`
  );
  hub = await openHub(cdp, control, extensionId);
  const migratedV3 = await waitFor(() =>
    evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.get(null).then((all) => {
        const entries = Object.fromEntries(Object.entries(all).filter(([key]) => key.startsWith('entry:')).map(([, entry]) => [entry.id, entry]));
        const index = all['index:newtab'] ?? [];
        return all.meta?.schemaVersion === 3 && ${JSON.stringify(classificationCases.map(([id]) => id))}.every((id) => entries[id]?.service)
          ? { meta: all.meta, entries, index }
          : null;
      })`,
      1
    )
  );
  const classificationActual = classificationCases.map(([id]) => migratedV3?.entries?.[id]?.service);
  const classificationExpected = classificationCases.map(([, , , expected]) => expected);
  check(
    "r. service classification uses exact host boundaries",
    JSON.stringify(classificationActual) === JSON.stringify(classificationExpected),
    `actual=${JSON.stringify(classificationActual)}`
  );
  check(
    "u. schema v2 migrates every entry and index to v3",
    migratedV3?.meta?.schemaVersion === 3 &&
      classificationCases.every(([id, , , expected]) => migratedV3.entries[id]?.service === expected) &&
      migratedV3.index.every((entry) => typeof entry.service === "string"),
    `schema=${migratedV3?.meta?.schemaVersion} entries=${Object.keys(migratedV3?.entries ?? {}).length} index=${migratedV3?.index?.length}`
  );
  const migrationSnapshot = JSON.stringify(migratedV3?.entries);
  await closeHubTargets(cdp);
  hub = await openHub(cdp, control, extensionId);
  const migratedAgain = await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.get(null).then((all) => Object.fromEntries(Object.entries(all).filter(([key]) => key.startsWith('entry:')).map(([, entry]) => [entry.id, entry])))`
  );
  check(
    "u. schema v3 migration is idempotent",
    JSON.stringify(migratedAgain) === migrationSnapshot,
    `before=${Object.keys(migratedV3?.entries ?? {}).length} after=${Object.keys(migratedAgain ?? {}).length}`
  );

  await resetHubFixture(cdp, control.sessionId, { clearRules: true });
  await evalIn(cdp, control.sessionId, "chrome.storage.local.set({ meta: { schemaVersion: 3, backfillDoneAt: null } })");
  hub = await openHub(cdp, control, extensionId);
  const seededRules = await waitFor(() =>
    evalIn(
      cdp,
      control.sessionId,
      "chrome.storage.local.get('serviceRules').then((got) => got.serviceRules?.rules?.length ? got.serviceRules : null)",
      1
    )
  );
  const customizedRules = structuredClone(seededRules);
  customizedRules.version = 987;
  const otherIndex = customizedRules.rules.findIndex((rule) => rule.id === "other");
  customizedRules.rules.splice(otherIndex < 0 ? customizedRules.rules.length : otherIndex, 0, {
    id: "custom-e2e",
    label: "Custom E2E",
    match: { host: ["custom-e2e.test"] },
    color: "--svc-ai",
    origin: "user",
    hits: 0
  });
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({ serviceRules: ${JSON.stringify(customizedRules)} })`
  );
  await closeHubTargets(cdp);
  hub = await openHub(cdp, control, extensionId);
  const preservedRules = await evalIn(
    cdp,
    control.sessionId,
    "chrome.storage.local.get('serviceRules').then((got) => got.serviceRules)"
  );
  check(
    "u2. existing service rules are never overwritten by the seed",
    stableStringify(preservedRules) === stableStringify(customizedRules),
    `version=${preservedRules?.version} rules=${preservedRules?.rules?.length}`
  );

  await resetHubFixture(cdp, control.sessionId, { closeTabs: true });
  const promotionHost = "example-newsite.test";
  const promotionEntries = Array.from({ length: 5 }, (_, index) =>
    fixtureEntry({
      id: `u3-${index + 1}`,
      url: `https://${promotionHost}/item-${index + 1}`,
      service: "other",
      title: `promotion-${index + 1}`
    })
  );
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({ ...${JSON.stringify(entryRecord(promotionEntries.slice(0, 4)))}, 'index:newtab': ${JSON.stringify(promotionEntries.slice(0, 4))} })`
  );
  hub = await openHub(cdp, control, extensionId);
  const rulesAtFour = await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.get('serviceRules').then((got) => got.serviceRules.rules.filter((rule) => rule.origin === 'auto' && rule.match?.host?.includes(${JSON.stringify(promotionHost)})))`
  );
  check("u3. four unmatched entries do not auto-promote", rulesAtFour.length === 0, `auto=${rulesAtFour.length}`);

  await closeHubTargets(cdp);
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({ ...${JSON.stringify(entryRecord([promotionEntries[4]]))}, 'index:newtab': ${JSON.stringify(promotionEntries)} })`
  );
  hub = await openHub(cdp, control, extensionId);
  const promotedAtFive = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(async () => {
        const got = await chrome.storage.local.get('serviceRules');
        const rules = got.serviceRules.rules.filter((rule) => rule.origin === 'auto' && rule.match?.host?.includes(${JSON.stringify(promotionHost)}));
        if (rules.length !== 1) return null;
        const chip = [...document.querySelectorAll('[data-service-id]')].find((item) => item.dataset.serviceId === rules[0].id);
        return chip ? { rules, chipCount: Number(chip.dataset.count) } : null;
      })()`,
      1
    )
  );
  const promotionDiagnostic = await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.get(null).then((all) => ({ entries: Object.values(all).filter((value) => value?.url?.startsWith('https://${promotionHost}/')).map((entry) => ({ id: entry.id, url: entry.url, kind: entry.kind, service: entry.service })), auto: all.serviceRules.rules.filter((rule) => rule.origin === 'auto') }))`
  );
  check(
    "u3. fifth unmatched entry auto-promotes to an independent chip",
    promotedAtFive?.rules?.length === 1 && promotedAtFive.chipCount === 5,
    `auto=${promotedAtFive?.rules?.length ?? 0} chip=${promotedAtFive?.chipCount} stored=${promotionDiagnostic?.entries?.length}`
  );

  await resetHubFixture(cdp, control.sessionId);
  const serviceEntries = [
    ...Array.from({ length: 5 }, (_, index) => fixtureEntry({
      id: `s-dev-${index}`,
      url: `https://github.com/e2e/dev-${index}`,
      service: "dev",
      title: index < 3 ? `service-e2e-hit dev ${index}` : `dev ${index}`
    })),
    ...Array.from({ length: 3 }, (_, index) => fixtureEntry({
      id: `s-ai-${index}`,
      url: `https://claude.ai/chat/${index}`,
      service: "ai",
      title: index < 2 ? `service-e2e-hit ai ${index}` : `ai ${index}`
    })),
    ...Array.from({ length: 2 }, (_, index) => fixtureEntry({
      id: `s-sheet-${index}`,
      url: `https://docs.google.com/spreadsheets/d/e2e-${index}`,
      service: "sheet",
      title: index < 1 ? `service-e2e-hit sheet ${index}` : `sheet ${index}`
    }))
  ];
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({ ...${JSON.stringify(entryRecord(serviceEntries))}, 'index:newtab': ${JSON.stringify(serviceEntries)} })`
  );
  hub = await openHub(cdp, control, extensionId);
  const initialChipOrder = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const chips = [...document.querySelectorAll('[data-testid="service-chips"] .service-chip')].map((chip) => [chip.dataset.serviceId, Number(chip.dataset.count)]);
        return chips.length === 3 ? chips : null;
      })()`,
      1
    )
  );
  await evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const input = document.querySelector('[data-testid="hub-search"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'service-e2e-hit');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`
  );
  const searchedChipOrder = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const chips = [...document.querySelectorAll('[data-testid="service-chips"] .service-chip')].map((chip) => [chip.dataset.serviceId, Number(chip.dataset.count)]);
        return JSON.stringify(chips) === JSON.stringify([['dev',3],['ai',2],['sheet',1]]) ? chips : null;
      })()`,
      1
    )
  );
  await evalIn(cdp, hub.sessionId, "document.querySelector('[data-testid=\"service-chip-dev\"]').click()", 1);
  const devFiltered = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const rows = [...document.querySelectorAll('[data-entry-id]')];
        return rows.length === 3 && rows.every((row) => row.dataset.kind === 'web' && row.dataset.serviceId === 'dev') ? rows.length : null;
      })()`,
      1
    )
  );
  await evalIn(cdp, hub.sessionId, "document.querySelector('[data-testid=\"service-chip-ai\"]').click()", 1);
  const orFiltered = await waitFor(() =>
    evalIn(cdp, hub.sessionId, "document.querySelectorAll('[data-entry-id]').length === 5 ? 5 : null", 1)
  );
  check(
    "s. service chips sort, recount, AND-filter, and OR within the service axis",
    JSON.stringify(initialChipOrder) === JSON.stringify([["dev", 5], ["ai", 3], ["sheet", 2]]) &&
      JSON.stringify(searchedChipOrder) === JSON.stringify([["dev", 3], ["ai", 2], ["sheet", 1]]) &&
      devFiltered === 3 && orFiltered === 5,
    `initial=${JSON.stringify(initialChipOrder)} search=${JSON.stringify(searchedChipOrder)} dev=${devFiltered} or=${orFiltered}`
  );

  await evalIn(cdp, hub.sessionId, "document.querySelector('[data-testid=\"kind-tab-html\"]').click()", 1);
  const serviceStripGone = await waitFor(() =>
    evalIn(cdp, hub.sessionId, "!document.querySelector('[data-testid=\"service-chips\"]')", 1)
  );
  check("t. html-only kind filter removes the service chip row from DOM", Boolean(serviceStripGone));

  await resetHubFixture(cdp, control.sessionId);
  const distinctDevHosts = [
    "github.com",
    "gitlab.com",
    "stackoverflow.com",
    "developer.mozilla.org",
    "developer.chrome.com"
  ];
  const devServiceGroupEntries = distinctDevHosts.map((host, index) => fixtureEntry({
    id: `x-dev-service-${index}`,
    url: `https://${host}/e2e/service-group-${index}`,
    service: "dev",
    title: `dev service group ${index}`
  }));
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({ ...${JSON.stringify(entryRecord(devServiceGroupEntries))}, 'index:newtab': ${JSON.stringify(devServiceGroupEntries)} })`
  );
  hub = await openHub(cdp, control, extensionId);
  const devServiceGroupReady = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `Number(document.querySelector('[data-testid="band-count-recent"]')?.textContent) === ${devServiceGroupEntries.length}`,
      1
    )
  );
  const devServiceGroupState = await evalIn(
    cdp,
    hub.sessionId,
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
      const fixtureIds = new Set(${JSON.stringify(devServiceGroupEntries.map((entry) => entry.id))});
      const groups = [...document.querySelectorAll('[data-testid="band-recent"] .hub-group')].map((group) => ({
        name: group.querySelector('.group-title')?.textContent?.trim(),
        count: Number(group.querySelector('.group-count')?.textContent),
        ids: [...group.querySelectorAll('[data-entry-id]')].map((row) => row.dataset.entryId).filter((id) => fixtureIds.has(id))
      })).filter((group) => group.ids.length > 0);
      resolve({
        recentCount: Number(document.querySelector('[data-testid="band-count-recent"]')?.textContent ?? -1),
        layout: JSON.parse(localStorage.getItem('tabhub:layout') ?? 'null'),
        groups
      });
    })))`,
    1
  );
  check(
    "x0. five singleton dev hosts stay in one service group",
    Boolean(devServiceGroupReady) &&
      devServiceGroupState?.groups.length === 1 &&
      devServiceGroupState.groups[0].name === S.service.dev &&
      devServiceGroupState.groups[0].count === 5 &&
      devServiceGroupState.groups[0].ids.length === 5 &&
      devServiceGroupState.groups[0].name !== S.group.misc,
    JSON.stringify(devServiceGroupState)
  );

  await resetHubFixture(cdp, control.sessionId);
  const splitDevHost = "github.com";
  const devHostSplitEntries = [
    ...Array.from({ length: 4 }, (_, index) => fixtureEntry({
      id: `y-dev-host-${index}`,
      url: `https://${splitDevHost}/e2e/host-group-${index}`,
      service: "dev",
      title: `dev host group ${index}`
    })),
    fixtureEntry({
      id: "y-dev-service-gitlab",
      url: "https://gitlab.com/e2e/service-remainder",
      service: "dev",
      title: "dev service remainder gitlab"
    }),
    fixtureEntry({
      id: "y-dev-service-stackoverflow",
      url: "https://stackoverflow.com/questions/e2e-service-remainder",
      service: "dev",
      title: "dev service remainder stackoverflow"
    })
  ];
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({ ...${JSON.stringify(entryRecord(devHostSplitEntries))}, 'index:newtab': ${JSON.stringify(devHostSplitEntries)} })`
  );
  hub = await openHub(cdp, control, extensionId);
  const devHostSplitReady = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `Number(document.querySelector('[data-testid="band-count-recent"]')?.textContent) === ${devHostSplitEntries.length}`,
      1
    )
  );
  const devHostSplitState = await evalIn(
    cdp,
    hub.sessionId,
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
      const fixtureIds = new Set(${JSON.stringify(devHostSplitEntries.map((entry) => entry.id))});
      const groups = [...document.querySelectorAll('[data-testid="band-recent"] .hub-group')].map((group) => ({
        name: group.querySelector('.group-title')?.textContent?.trim(),
        count: Number(group.querySelector('.group-count')?.textContent),
        ids: [...group.querySelectorAll('[data-entry-id]')].map((row) => row.dataset.entryId).filter((id) => fixtureIds.has(id))
      })).filter((group) => group.ids.length > 0);
      resolve({
        recentCount: Number(document.querySelector('[data-testid="band-count-recent"]')?.textContent ?? -1),
        layout: JSON.parse(localStorage.getItem('tabhub:layout') ?? 'null'),
        groups
      });
    })))`,
    1
  );
  const splitHostGroup = devHostSplitState?.groups.find((group) => group.name === splitDevHost);
  const devRemainderGroup = devHostSplitState?.groups.find((group) => group.name === S.service.dev);
  const splitHostIds = devHostSplitEntries.slice(0, 4).map((entry) => entry.id).sort();
  const devRemainderIds = devHostSplitEntries.slice(4).map((entry) => entry.id).sort();
  check(
    "y0. frequent dev host splits from the service remainder",
    Boolean(devHostSplitReady) &&
      devHostSplitState?.groups.length === 2 &&
      splitHostGroup?.count === 4 &&
      JSON.stringify(splitHostGroup.ids.sort()) === JSON.stringify(splitHostIds) &&
      devRemainderGroup?.count === 2 &&
      JSON.stringify(devRemainderGroup.ids.sort()) === JSON.stringify(devRemainderIds) &&
      !devHostSplitState.groups.some((group) => group.name === S.group.misc),
    JSON.stringify(devHostSplitState)
  );

  await resetHubFixture(cdp, control.sessionId);
  const previewHubId = "888888888888";
  const missingPreviewHubId = "999999999999";
  const previewUrls = {
    callout: `file:///C:/e2e/preview/callout__${previewHubId}.html`,
    long: `file:///C:/e2e/preview/long__${missingPreviewHubId}.html`,
    paragraph: "file:///C:/e2e/preview/paragraph.html",
    timeout: "file:///C:/e2e/preview/timeout.html",
    guardedWeb: "https://example.com/e2e/inconsistent-kind.html",
    web: "https://example.com/e2e/preview-web",
    pdf: "https://drive.google.com/e2e/preview-document.pdf"
  };
  const calloutText = "A".repeat(400);
  const longCalloutText = "B".repeat(700);
  const previewHeadings = ["First correction", "Inspection results", "Next action", "Appendix", "History"];
  const previewHubDescription = "Cached hub description for the readable preview.";
  const previewHubTags = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta"];
  const previewHubRow = hubIndexFixtureRow({
    id: previewHubId,
    title: "Indexed preview fixture",
    description: previewHubDescription,
    tags: previewHubTags,
    prefix: "callout"
  });
  const paragraphText = "This paragraph is deliberately longer than eighty characters so the preview parser selects the first substantial paragraph immediately following the heading.";
  const previewHtml = {
    [previewUrls.callout]: `<!doctype html><title>Callout fallback title</title><nav><div class="callout">Hidden navigation callout</div></nav><div class="callout">${calloutText}</div>${previewHeadings.map((heading) => `<h2>${heading}</h2>`).join("")}<table><tr><td>1</td></tr><tr><td>2</td></tr><tr><td>3</td></tr></table><span class="chip ok">A</span><span class="chip ok">B</span><span class="chip warn">C</span><span class="chip ng">D</span><svg></svg>`,
    [previewUrls.long]: `<!doctype html><title>Long callout</title><div class="callout">${longCalloutText}</div><h2>Long document</h2>`,
    [previewUrls.paragraph]: `<!doctype html><title>Paragraph fallback title</title><h2>Summary</h2><p>${paragraphText}</p>`
  };
  const previewEntries = [
    fixtureEntry({ id: "preview-callout", url: previewUrls.callout, kind: "html", group: "preview-case", title: "A complete preview title that is intentionally longer than the dense row can display" }),
    fixtureEntry({ id: "preview-paragraph", url: previewUrls.paragraph, kind: "html", group: "preview-case", title: "Paragraph preview" }),
    fixtureEntry({ id: "preview-long", url: previewUrls.long, kind: "html", group: "preview-case", title: "Long preview" }),
    fixtureEntry({ id: "preview-timeout", url: previewUrls.timeout, kind: "html", group: "preview-case", title: "Timeout preview" }),
    fixtureEntry({ id: "preview-guarded-web", url: previewUrls.guardedWeb, kind: "html", group: "preview-case", title: "Guarded inconsistent preview" }),
    fixtureEntry({ id: "preview-web", url: previewUrls.web, kind: "web", service: "other", title: "Web preview" }),
    fixtureEntry({ id: "preview-pdf", url: previewUrls.pdf, kind: "pdf", group: "preview-case", title: "PDF preview" })
  ];
  previewEntries[0].visitCount = 7;
  previewEntries[0].pinned = true;
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({
      ...${JSON.stringify(entryRecord(previewEntries))},
      'index:newtab': ${JSON.stringify(previewEntries)},
      'excerpt:legacy-one': { excerpt: 'old' },
      'excerpt:legacy-two': { excerpt: 'old' },
      [${JSON.stringify(HUB_INDEX_SETTINGS_KEY)}]: { sourceUrl: ${JSON.stringify(HUB_INDEX_SMALL_URL)} },
      [${JSON.stringify(HUB_INDEX_CACHE_KEY)}]: ${JSON.stringify({
        sourceUrl: HUB_INDEX_SMALL_URL,
        rows: [previewHubRow],
        fetchedAt: Date.now(),
        version: 2
      })}
    })`
  );
  const previewInitScript = `(() => {
    const fixtures = ${JSON.stringify(previewHtml)};
    const timeoutUrl = ${JSON.stringify(previewUrls.timeout)};
    const nativeFetch = globalThis.fetch.bind(globalThis);
    globalThis.__previewFetchState = { calls: [] };
    globalThis.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url;
      const call = { url, hasSignal: Boolean(init.signal), at: performance.now() };
      globalThis.__previewFetchState.calls.push(call);
      if (url === timeoutUrl) {
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            call.abortedAt = performance.now();
            reject(init.signal.reason ?? new DOMException('Aborted', 'AbortError'));
          }, { once: true });
        });
      }
      if (Object.hasOwn(fixtures, url)) return Promise.resolve(new Response(fixtures[url], { status: 200 }));
      return nativeFetch(input, init);
    };
  })();`;
  hub = await openHub(cdp, control, extensionId, { initScript: previewInitScript });
  await sleep(250);
  const legacyPreviewKeys = await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.get(null).then((all) => Object.keys(all).filter((key) => key.startsWith('excerpt:')))` ,
    1
  );
  check("x0. startup removes every legacy excerpt cache key", legacyPreviewKeys?.length === 0, JSON.stringify(legacyPreviewKeys));
  const initialPreviewFetches = await evalIn(cdp, hub.sessionId, "globalThis.__previewFetchState.calls.length", 1);
  check("x. initial render performs zero fetches", initialPreviewFetches === 0, `fetches=${initialPreviewFetches}`);

  const quickHoverReady = await hoverEntry(cdp, hub.sessionId, "preview-callout");
  await sleep(100);
  await leaveHubRows(cdp, hub.sessionId);
  const quickHoverState = await evalIn(
    cdp,
    hub.sessionId,
    "({ card: Boolean(document.querySelector('[data-testid=\"preview-card\"]')), fetches: globalThis.__previewFetchState.calls.length })",
    1
  );
  await hoverEntry(cdp, hub.sessionId, "preview-callout");
  await sleep(225);
  const sustainedHoverState = await evalIn(
    cdp,
    hub.sessionId,
    "({ card: Boolean(document.querySelector('[data-testid=\"preview-card\"]')), fetches: globalThis.__previewFetchState.calls.length })",
    1
  );
  check(
    "y. 100ms hover does not fire and 200ms hover shows the card",
    quickHoverReady && !quickHoverState.card && quickHoverState.fetches === 0 && sustainedHoverState.card && sustainedHoverState.fetches === 1,
    `quick=${JSON.stringify(quickHoverState)} sustained=${JSON.stringify(sustainedHoverState)}`
  );

  const calloutPreviewState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const excerpt = document.querySelector('[data-testid="preview-excerpt"]')?.textContent;
        const shape = document.querySelector('[data-testid="preview-shape"]')?.textContent;
        const title = document.querySelector('[data-testid="preview-title"]')?.textContent;
        const activity = document.querySelector('[data-testid="preview-activity"]')?.textContent;
        const toc = document.querySelector('[data-testid="preview-toc"]')?.textContent;
        const hubDescription = document.querySelector('[data-testid="preview-hubdesc"]')?.textContent;
        const hubTags = [...document.querySelectorAll('[data-testid="preview-hub-tags"] > span')].map((tag) => tag.textContent);
        const size = document.querySelector('[data-testid="preview-size"]')?.textContent;
        const kind = document.querySelector('[data-testid="preview-kind"]')?.textContent;
        const cardId = document.querySelector('[data-testid="preview-card"]')?.id;
        const describedBy = document.querySelector('[data-entry-id="preview-callout"]')?.getAttribute('aria-describedby');
        const fetchUrls = globalThis.__previewFetchState.calls.map((call) => call.url);
        return excerpt && hubDescription ? { excerpt, shape, title, activity, toc, hubDescription, hubTags, size, kind, cardId, describedBy, fetchUrls } : null;
      })()`,
      1
    )
  );
  const shortPreviewFade = await evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const card = document.querySelector('[data-testid="preview-card"]');
      if (!card || card.dataset.previewEntryId !== 'preview-callout') return null;
      return {
        overflowing: card.classList.contains('is-overflowing'),
        scrollHeight: card.scrollHeight,
        clientHeight: card.clientHeight
      };
    })()`,
    1
  );
  check(
    "v020-m1. short callout preview has no overflow fade class",
    Boolean(shortPreviewFade) &&
      shortPreviewFade.overflowing === false &&
      shortPreviewFade.scrollHeight <= shortPreviewFade.clientHeight,
    JSON.stringify(shortPreviewFade)
  );
  check(
    "z. first readable callout becomes the excerpt",
    calloutPreviewState?.excerpt === calloutText &&
      calloutPreviewState.excerpt.length === 400 &&
      !calloutPreviewState.excerpt.endsWith("…") &&
      calloutPreviewState.title === previewEntries[0].title &&
      calloutPreviewState.activity?.includes(S.preview.visits(7)) &&
      calloutPreviewState.activity?.includes(S.preview.pinned),
    JSON.stringify(calloutPreviewState)
  );
  const expectedToc = `${S.preview.headingsLead} ${previewHeadings.slice(0, 3).join(" / ")}`;
  check(
    "z1. preview toc shows only the first three h2 headings",
    calloutPreviewState?.toc === expectedToc &&
      !calloutPreviewState.toc.includes(previewHeadings[3]) &&
      !calloutPreviewState.toc.includes(previewHeadings[4]),
    JSON.stringify(calloutPreviewState)
  );
  check(
    "z2. cached hub description and five tags appear without a hub fetch",
    calloutPreviewState?.hubDescription === previewHubDescription &&
      JSON.stringify(calloutPreviewState.hubTags) === JSON.stringify([...previewHubTags.slice(0, 5), S.hubIndex.moreTags(2)]) &&
      calloutPreviewState.size === formatPreviewSize(new TextEncoder().encode(previewHtml[previewUrls.callout]).byteLength) &&
      calloutPreviewState.kind === ".html" &&
      calloutPreviewState.cardId === calloutPreviewState.describedBy &&
      !calloutPreviewState.fetchUrls.includes(HUB_INDEX_SMALL_URL),
    JSON.stringify(calloutPreviewState)
  );
  const expectedShape = [
    S.preview.shapeHeadings(5),
    S.preview.shapeTables(1, 3),
    S.preview.shapeChips(2, 1, 1),
    S.preview.shapeFigures(1)
  ].join(" · ");
  check("ab. structure summary reports headings, table rows, chips, and figures", calloutPreviewState?.shape === expectedShape, calloutPreviewState?.shape ?? "missing");

  const cachedCallout = await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.get('excerpt2:preview-callout').then((got) => got['excerpt2:preview-callout'])`,
    1
  );
  await leaveHubRows(cdp, hub.sessionId);
  await sleep(125);
  const hiddenAfterLeave = await evalIn(cdp, hub.sessionId, "!document.querySelector('[data-testid=\"preview-card\"]')", 1);
  await hoverEntry(cdp, hub.sessionId, "preview-callout");
  const cachedHoverState = await waitFor(() => evalIn(
    cdp,
    hub.sessionId,
    `document.querySelector('[data-testid="preview-excerpt"]')?.textContent === ${JSON.stringify(calloutText)}
      ? ({ fetches: globalThis.__previewFetchState.calls.length, excerpt: document.querySelector('[data-testid="preview-excerpt"]')?.textContent })
      : null`,
    1
  )) ?? await evalIn(
    cdp,
    hub.sessionId,
    "({ fetches: globalThis.__previewFetchState.calls.length, excerpt: document.querySelector('[data-testid=\"preview-excerpt\"]')?.textContent })",
    1
  );
  check(
    "ac. second hover reads excerpt storage cache without refetching",
    hiddenAfterLeave && cachedCallout?.excerpt === calloutText && cachedHoverState.fetches === 1 && cachedHoverState.excerpt === calloutText,
    `hidden=${hiddenAfterLeave} cache=${Boolean(cachedCallout)} state=${JSON.stringify(cachedHoverState)}`
  );

  await leaveHubRows(cdp, hub.sessionId);
  await hoverEntry(cdp, hub.sessionId, "preview-paragraph");
  await sleep(225);
  const paragraphExcerpt = await waitFor(() =>
    evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="preview-excerpt"]')?.textContent === ${JSON.stringify(paragraphText)} ? ${JSON.stringify(paragraphText)} : null`, 1)
  );
  check("aa. long paragraph after the first heading becomes the excerpt", paragraphExcerpt === paragraphText, paragraphExcerpt ?? "missing");

  await leaveHubRows(cdp, hub.sessionId);
  const focusPreviewState = await evalIn(
    cdp,
    hub.sessionId,
    `new Promise((resolve) => {
      const row = document.querySelector('[data-entry-id="preview-paragraph"]');
      row?.focus();
      requestAnimationFrame(() => {
        const focused = document.activeElement === row;
        const id = document.querySelector('[data-testid="preview-card"]')?.dataset.previewEntryId;
        row?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        requestAnimationFrame(() => resolve({ focused, id, arrowId: document.activeElement?.dataset.entryId, arrowPreviewId: document.querySelector('[data-testid="preview-card"]')?.dataset.previewEntryId }));
      });
    })`,
    1
  );
  check(
    "y2. keyboard focus and arrow movement show the same preview card immediately",
    focusPreviewState?.focused && focusPreviewState.id === "preview-paragraph" && focusPreviewState.arrowId === "preview-callout" && focusPreviewState.arrowPreviewId === "preview-callout",
    JSON.stringify(focusPreviewState)
  );
  await evalIn(cdp, hub.sessionId, "document.querySelector('[data-testid=\"hub-search\"]')?.focus()", 1);

  await leaveHubRows(cdp, hub.sessionId);
  await hoverEntry(cdp, hub.sessionId, "preview-guarded-web");
  await sleep(225);
  const guardedWebState = await evalIn(
    cdp,
    hub.sessionId,
    "({ id: document.querySelector('[data-testid=\"preview-card\"]')?.dataset.previewEntryId, excerpt: Boolean(document.querySelector('[data-testid=\"preview-excerpt\"]')), fetches: globalThis.__previewFetchState.calls.length })",
    1
  );
  check(
    "ad0. preview fetch boundary rejects a non-file URL even with inconsistent html kind",
    guardedWebState.id === "preview-guarded-web" && !guardedWebState.excerpt && guardedWebState.fetches === 2,
    JSON.stringify(guardedWebState)
  );

  await leaveHubRows(cdp, hub.sessionId);
  const nonHtmlStates = [];
  for (const entryId of ["preview-web", "preview-pdf"]) {
    await hoverEntry(cdp, hub.sessionId, entryId);
    await sleep(225);
    nonHtmlStates.push(await evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const card = document.querySelector('[data-testid="preview-card"]');
        return {
          id: card?.dataset.previewEntryId,
          title: card?.querySelector('[data-testid="preview-title"]')?.textContent,
          source: card?.querySelector('[data-testid="preview-source"]')?.textContent,
          activity: card?.querySelector('[data-testid="preview-activity"]')?.textContent,
          kind: card?.querySelector('[data-testid="preview-kind"]')?.textContent,
          pdfNote: card?.querySelector('[data-testid="preview-pdf-note"]')?.textContent,
          excerpt: Boolean(card?.querySelector('[data-testid="preview-excerpt"]')),
          toc: Boolean(card?.querySelector('[data-testid="preview-toc"]')),
          shape: Boolean(card?.querySelector('[data-testid="preview-shape"]')),
          hubDescription: Boolean(card?.querySelector('[data-testid="preview-hubdesc"]')),
          hubTags: Boolean(card?.querySelector('[data-testid="preview-hub-tags"]')),
          size: Boolean(card?.querySelector('[data-testid="preview-size"]')),
          fetches: globalThis.__previewFetchState.calls.length
        };
      })()`,
      1
    ));
    await leaveHubRows(cdp, hub.sessionId);
    await sleep(125);
  }
  check(
    "ad. Web card remains the v0.16 metadata-only display",
    nonHtmlStates[0]?.id === "preview-web" &&
      nonHtmlStates[0].title === "Web preview" &&
      nonHtmlStates[0].source?.includes("example.com") &&
      nonHtmlStates[0].source?.includes(S.service.other) &&
      nonHtmlStates[0].activity === `${S.preview.ago(0)} · ${S.preview.visits(2)}` &&
      !nonHtmlStates[0].kind &&
      !nonHtmlStates[0].pdfNote &&
      !nonHtmlStates[0].excerpt &&
      !nonHtmlStates[0].toc &&
      !nonHtmlStates[0].shape &&
      !nonHtmlStates[0].hubDescription &&
      !nonHtmlStates[0].hubTags &&
      !nonHtmlStates[0].size &&
      nonHtmlStates[0].fetches === 2,
    JSON.stringify(nonHtmlStates[0])
  );
  check(
    "ad1. PDF card shows its note without HTML preview blocks or fetches",
      nonHtmlStates[1]?.id === "preview-pdf" &&
      nonHtmlStates[1].source?.includes(S.service.drive) &&
      nonHtmlStates[1].source?.includes("drive.google.com") &&
      nonHtmlStates[1].kind === ".pdf" &&
      nonHtmlStates[1].pdfNote === S.preview.pdfNote &&
      !nonHtmlStates[1].excerpt &&
      !nonHtmlStates[1].toc &&
      !nonHtmlStates[1].shape &&
      !nonHtmlStates[1].hubDescription &&
      !nonHtmlStates[1].hubTags &&
      !nonHtmlStates[1].size &&
      nonHtmlStates[1].fetches === 2,
    JSON.stringify(nonHtmlStates[1])
  );

  await hoverEntry(cdp, hub.sessionId, "preview-timeout");
  await sleep(225);
  const timeoutStartedState = await evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const call = globalThis.__previewFetchState.calls.find((item) => item.url === ${JSON.stringify(previewUrls.timeout)});
      return { card: Boolean(document.querySelector('[data-testid="preview-card"]')), hasSignal: call?.hasSignal, startedAt: call?.at };
    })()`,
    1
  );
  await sleep(1550);
  const observedAbortElapsed = await waitFor(
    () => evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const call = globalThis.__previewFetchState.calls.find((item) => item.url === ${JSON.stringify(previewUrls.timeout)});
        return call?.abortedAt ? call.abortedAt - call.at : null;
      })()`,
      1
    ),
    3000
  );
  const timeoutStateExpression = `(() => {
    const card = document.querySelector('[data-testid="preview-card"]');
    return {
      id: card?.dataset.previewEntryId,
      excerpt: Boolean(card?.querySelector('[data-testid="preview-excerpt"]')),
      shape: Boolean(card?.querySelector('[data-testid="preview-shape"]')),
      elapsed: performance.now() - ${Number(timeoutStartedState?.startedAt ?? 0)},
      abortElapsed: ${Number(observedAbortElapsed ?? 0)}
    };
  })()`;
  const timeoutState = await evalIn(cdp, hub.sessionId, timeoutStateExpression, 1);
  check(
    "ae. 1500ms timeout leaves a responsive metadata-only card",
    timeoutStartedState?.card &&
      timeoutStartedState.hasSignal &&
      timeoutState?.id === "preview-timeout" &&
      !timeoutState.excerpt &&
      !timeoutState.shape &&
      timeoutState.elapsed >= 1500 &&
      timeoutState.abortElapsed >= 1450 &&
      timeoutState.abortElapsed <= 1650,
    `started=${JSON.stringify(timeoutStartedState)} final=${JSON.stringify(timeoutState)}`
  );

  await leaveHubRows(cdp, hub.sessionId);
  await cdp.send(
    "Emulation.setDeviceMetricsOverride",
    { width: 1000, height: 500, deviceScaleFactor: 1, mobile: false },
    hub.sessionId
  );
  await evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const row = document.querySelector('[data-entry-id="preview-long"]');
      row.style.position = 'fixed';
      row.style.left = '20px';
      row.style.bottom = '2px';
      row.style.width = '280px';
      row.style.zIndex = '10';
      return row.getBoundingClientRect().bottom;
    })()`,
    1
  );
  await hoverEntry(cdp, hub.sessionId, "preview-long");
  await sleep(225);
  const longPreviewState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const card = document.querySelector('[data-testid="preview-card"]');
        const excerpt = card?.querySelector('[data-testid="preview-excerpt"]')?.textContent;
        if (!card || !excerpt) return null;
        const rect = card.getBoundingClientRect();
        const rowRect = document.querySelector('[data-entry-id="preview-long"]')?.getBoundingClientRect();
        return {
          excerpt,
          width: card.offsetWidth,
          left: rect.left,
          top: rect.top,
          bottom: rect.bottom,
          rowRight: rowRect?.right,
          rowTop: rowRect?.top,
          rowBottom: rowRect?.bottom,
          innerHeight,
          scrollWidth: card.scrollWidth,
          clientWidth: card.clientWidth,
          scrollHeight: card.scrollHeight,
          clientHeight: card.clientHeight,
          hubDescription: Boolean(card.querySelector('[data-testid="preview-hubdesc"]')),
          hubTags: Boolean(card.querySelector('[data-testid="preview-hub-tags"]'))
        };
      })()`,
      1
    )
  );
  check(
    "ae1. 700-character callout is truncated to 600 characters plus ellipsis",
    longPreviewState?.excerpt === `${longCalloutText.slice(0, 600)}…`,
    JSON.stringify(longPreviewState)
  );
  check(
    "ae2. unmatched hub id renders no hub description or tag elements",
    !longPreviewState?.hubDescription && !longPreviewState?.hubTags,
    JSON.stringify(longPreviewState)
  );
  check(
    "ae3. 460px preview stays inside the viewport beside a bottom-edge row",
    longPreviewState?.width === 460 &&
      longPreviewState.top >= 0 &&
      longPreviewState.bottom <= longPreviewState.innerHeight &&
      longPreviewState.scrollWidth === longPreviewState.clientWidth &&
      longPreviewState.scrollHeight >= longPreviewState.clientHeight,
    JSON.stringify(longPreviewState)
  );
  const previewClipState = await evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const card = document.querySelector('[data-testid="preview-card"]');
      if (!card) return null;
      const style = getComputedStyle(card);
      return {
        present: true,
        overflowY: style.overflowY,
        overflow: style.overflow,
        pointerEvents: style.pointerEvents
      };
    })()`,
    1
  );
  check(
    "ae4. preview card clips overflow and does not capture pointer events",
    previewClipState?.present &&
      previewClipState.overflowY === "hidden" &&
      previewClipState.pointerEvents === "none",
    JSON.stringify(previewClipState)
  );
  const longPreviewFade = await evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const card = document.querySelector('[data-testid="preview-card"]');
      if (!card || card.dataset.previewEntryId !== 'preview-long') return null;
      return {
        overflowing: card.classList.contains('is-overflowing'),
        scrollHeight: card.scrollHeight,
        clientHeight: card.clientHeight
      };
    })()`,
    1
  );
  check(
    "v020-m1b. 700-character preview uses the overflow fade class",
    Boolean(longPreviewFade) &&
      longPreviewFade.overflowing === true &&
      longPreviewFade.scrollHeight > longPreviewFade.clientHeight,
    JSON.stringify(longPreviewFade)
  );
  await leaveHubRows(cdp, hub.sessionId);
  await cdp.send("Emulation.clearDeviceMetricsOverride", {}, hub.sessionId);

  await resetHubFixture(cdp, control.sessionId);
  const hubSmallRoot = dirname(dirname(HUB_INDEX_SMALL_PATH));
  const duplicateRow = hubIndexSmallRows.find((row) => row.i === HUB_INDEX_FIXTURE_IDS.duplicate);
  const duplicateUrl = pathToFileURL(join(hubSmallRoot, duplicateRow.p)).href;
  const hubLedgerEntries = [
    fixtureEntry({ id: "hub-ledger-duplicate", url: duplicateUrl, kind: "html", group: "DuplicateCase", title: "dedupneedle ledger copy" }),
    fixtureEntry({ id: "hub-ledger-category", url: "file:///C:/e2e/hub-index/casefilter-ledger.html", kind: "html", group: "UnifiedCase", title: "casefilter ledger document" }),
    fixtureEntry({ id: "hub-ledger-normal", url: "file:///C:/e2e/hub-index/ledger-normal.html", kind: "html", group: "LedgerCase", title: "ledgerneedle normal document" }),
    fixtureEntry({ id: "hub-ledger-tree-preview", url: FILE_HTML, kind: "html", group: "LedgerCase", title: "サンプル 第2回 プレビュー確認" })
  ];
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({
      ...${JSON.stringify(entryRecord(hubLedgerEntries))},
      'index:newtab': ${JSON.stringify(hubLedgerEntries)},
      [${JSON.stringify(HUB_INDEX_SETTINGS_KEY)}]: { sourceUrl: ${JSON.stringify(HUB_INDEX_SMALL_URL)} }
    })`
  );
  const hubIndexSpy = hubIndexSpyScript([HUB_INDEX_SMALL_URL, HUB_INDEX_MISSING_URL, HUB_INDEX_PERF_URL]);
  const openTreeFixture = () => openHub(cdp, control, extensionId, {
    initScript: hubIndexSpy + "\n" + hubTagMockScript(hubIndexSmallRows)
  });
  hub = await openTreeFixture();
  const hubBrowseCount = hubIndexSmallRows.filter((row) =>
    row.r !== "disposable" && row.k !== "converted" && row.gl !== false && row.i !== HUB_INDEX_FIXTURE_IDS.duplicate
  ).length;
  const afState = await waitFor(() => evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const total = Number(document.querySelector('[data-testid="band-count-hub-index"]')?.textContent);
      if (total !== ${hubBrowseCount}) return null;
      return {
        total,
        fetches: globalThis.__hubIndexFetches.length,
        rows: document.querySelectorAll('[data-testid="band-rows-hub-index"] [data-hub-index-id]').length,
        category: Boolean(document.querySelector('[data-category="CapCase"].category-chip'))
      };
    })()`,
    1
  ));
  check("af. the default all view reads the hub index and shows category filters", afState?.fetches === 1 && afState.rows === 100 && afState.category, JSON.stringify(afState));

  await setSearchQuery(cdp, hub.sessionId, "descneedle");
  const agSearch = await waitFor(() =>
    evalIn(cdp, hub.sessionId, "document.querySelector('[data-testid=\"band-count-hub-index\"]')?.textContent === '1'", 1)
  );
  await setSearchQuery(cdp, hub.sessionId, "");
  const agBrowse = await waitFor(() =>
    evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="band-count-hub-index"]')?.textContent === '${hubBrowseCount}'`, 1)
  );
  check("ag. clearing the search returns to the browse list", Boolean(agSearch && agBrowse));

  await setSearchQuery(cdp, hub.sessionId, "descneedle");
  const ahState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const row = document.querySelector('[data-hub-index-id=${JSON.stringify(HUB_INDEX_FIXTURE_IDS.description)}]');
        return row ? { title: row.querySelector('.hub-index-title')?.textContent, fetches: globalThis.__hubIndexFetches.length } : null;
      })()`,
      1
    )
  );
  check("ah. description-only text finds a hub document", ahState?.title === "Description-only document" && !ahState.title.includes("descneedle"), JSON.stringify(ahState));

  await setSearchQuery(cdp, hub.sessionId, "tagneedle");
  const aiState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const row = document.querySelector('[data-hub-index-id=${JSON.stringify(HUB_INDEX_FIXTURE_IDS.tag)}]');
        return row ? { title: row.querySelector('.hub-index-title')?.textContent, meta: row.querySelector('.hub-index-meta')?.textContent } : null;
      })()`,
      1
    )
  );
  check("ai. tag-only text finds a hub document", aiState?.title === "Tag-only document" && aiState.meta?.includes("tagneedle"), JSON.stringify(aiState));

  await setSearchQuery(cdp, hub.sessionId, "dedupneedle");
  const ajState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const ledger = document.querySelector('[data-entry-id="hub-ledger-duplicate"]');
        const duplicate = document.querySelector('[data-hub-index-id=${JSON.stringify(HUB_INDEX_FIXTURE_IDS.duplicate)}]');
        const control = document.querySelector('[data-hub-index-id=${JSON.stringify(HUB_INDEX_FIXTURE_IDS.dedupControl)}]');
        return ledger && control ? { ledger: true, duplicate: Boolean(duplicate), control: true } : null;
      })()`,
      1
    )
  );
  check("aj. ledger files are not duplicated in the hub band", ajState?.ledger && !ajState.duplicate && ajState.control, JSON.stringify(ajState));

  await setSearchQuery(cdp, hub.sessionId, "capneedle");
  const akState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const band = document.querySelector('[data-testid="band-hub-index"]');
        const rows = band?.querySelectorAll('[data-hub-index-id]');
        const count = document.querySelector('[data-testid="band-count-hub-index"]')?.textContent;
        const more = document.querySelector('[data-testid="hub-index-show-more"]')?.textContent;
        return rows?.length === 100 && count === "143" ? { rows: rows.length, count, more } : null;
      })()`,
      1
    )
  );
  await evalIn(cdp, hub.sessionId, "document.querySelector('[data-testid=\"hub-index-show-more\"]').click()", 1);
  const akFull = await waitFor(() => evalIn(cdp, hub.sessionId, `(
    document.querySelectorAll('[data-testid="band-rows-hub-index"] [data-hub-index-id]').length === 143
    && !document.querySelector('[data-testid="hub-index-show-more"]')
  )`, 1));
  await setSearchQuery(cdp, hub.sessionId, "result capneedle");
  const akReset = await waitFor(() => evalIn(cdp, hub.sessionId, `(
    document.querySelectorAll('[data-testid="band-rows-hub-index"] [data-hub-index-id]').length === 100
    && document.querySelector('[data-testid="hub-index-show-more"]')?.textContent === ${JSON.stringify(S.hubIndex.showMore(43))}
  )`, 1));
  check("ak. search reveals successive pages and resets to 100 matches for a new query",
    akState?.more === S.hubIndex.showMore(43) && Boolean(akFull && akReset), JSON.stringify(akState));

  await setSearchQuery(cdp, hub.sessionId, "ＭＥＭＯ　revision a１");
  const versionIds = [HUB_INDEX_FIXTURE_IDS.groupLatest, HUB_INDEX_FIXTURE_IDS.groupMiddle, HUB_INDEX_FIXTURE_IDS.groupFirst];
  const versionToggle = `[data-testid="hub-index-versions-toggle-${versionIds[0]}"]`;
  const versionState = await waitFor(() => evalIn(cdp, hub.sessionId, `(() => {
    const toggle = document.querySelector(${JSON.stringify(versionToggle)});
    if (!toggle) return null;
    return {
      label: toggle.textContent,
      ids: Array.from(document.querySelectorAll('[data-testid="band-rows-hub-index"] [data-hub-index-id]'), (row) => row.dataset.hubIndexId)
    };
  })()`, 1));
  await evalIn(cdp, hub.sessionId, `document.querySelector(${JSON.stringify(versionToggle)}).click()`, 1);
  const versionExpanded = await waitFor(() => evalIn(cdp, hub.sessionId, `(
    JSON.stringify(Array.from(document.querySelectorAll('[data-testid="band-rows-hub-index"] [data-hub-index-id]'), (row) => row.dataset.hubIndexId))
      === ${JSON.stringify(JSON.stringify(versionIds))}
  )`, 1));
  check("ak2. old-only normalized search lists the latest row and expands versions newest first",
    versionState?.label === S.hubIndex.otherVersions(2) && versionState.ids.join() === versionIds[0] && Boolean(versionExpanded),
    JSON.stringify(versionState));

  hub = await verifyHubTreeFlow({
    cdp, hub, evalIn, waitFor, check, setSearchQuery, hoverEntry, leaveHubRows, extensionId, profile: PROFILE,
    reopen: async () => {
      await closeHubTargets(cdp);
      return openTreeFixture();
    }
  });

  await setSearchQuery(cdp, hub.sessionId, "hiddenneedle");
  const excluded = await waitFor(() => evalIn(cdp, hub.sessionId, `(
    document.querySelector('[data-testid="band-count-hub-index"]')?.textContent === '0'
    && document.querySelector('[data-testid="hub-index-include-excluded"]')?.checked === false
  )`, 1));
  await evalIn(cdp, hub.sessionId, "document.querySelector('[data-testid=\"hub-index-include-excluded\"]').click()", 1);
  const included = await waitFor(() => evalIn(cdp, hub.sessionId, `(
    document.querySelector('[data-testid="band-count-hub-index"]')?.textContent === '2'
    && JSON.parse(localStorage.getItem('tabhub:layout')).includeExcludedHubIndex === true
  )`, 1));
  check("ak4. the inclusion switch recovers disposable and converted search results", Boolean(excluded && included));

  await setSearchQuery(cdp, hub.sessionId, "casefilter");
  const amBefore = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const unified = document.querySelector('.category-chip[data-category="UnifiedCase"]');
        const other = document.querySelector('.category-chip[data-category="OtherCase"]');
        return unified && other ? { unified: Number(unified.dataset.count), other: Number(other.dataset.count) } : null;
      })()`,
      1
    )
  );
  await evalIn(cdp, hub.sessionId, "document.querySelector('.category-chip[data-category=\"UnifiedCase\"]').click()", 1);
  const amAfter = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const hubRows = [...document.querySelectorAll('[data-testid="band-hub-index"] [data-hub-index-id]')];
        const ledger = Boolean(document.querySelector('[data-entry-id="hub-ledger-category"]'));
        const other = Boolean(document.querySelector('[data-hub-index-id=${JSON.stringify(HUB_INDEX_FIXTURE_IDS.otherCase)}]'));
        const layout = JSON.parse(localStorage.getItem('tabhub:layout') ?? 'null');
        return hubRows.length === 2 && ledger && !other && layout?.selectedCategories?.includes('UnifiedCase')
          ? { hubRows: hubRows.length, ledger, other, selected: layout.selectedCategories }
          : null;
      })()`,
      1
    )
  );
  check("am. category chips merge ledger and hub counts and filter as an AND axis", amBefore?.unified === 3 && amBefore.other === 1 && amAfter?.hubRows === 2 && amAfter.ledger && !amAfter.other, `before=${JSON.stringify(amBefore)} after=${JSON.stringify(amAfter)}`);

  await closeHubTargets(cdp);
  hub = await openHub(cdp, control, extensionId, { initScript: hubIndexSpy });
  await setSearchQuery(cdp, hub.sessionId, "casefilter");
  const anState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const rows = document.querySelectorAll('[data-testid="band-hub-index"] [data-hub-index-id]').length;
        const selected = document.querySelector('.category-chip[data-category="UnifiedCase"]')?.getAttribute('aria-pressed');
        const includeExcluded = document.querySelector('[data-testid="hub-index-include-excluded"]')?.checked;
        return rows === 2 ? { rows, selected, includeExcluded, fetches: globalThis.__hubIndexFetches.length } : null;
      })()`,
      1
    )
  );
  check("an. cache, category, and inclusion settings survive reopening", anState?.rows === 2 && anState.selected === "true" && anState.includeExcluded && anState.fetches === 0, JSON.stringify(anState));

  await evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const nativeNow = Date.now.bind(Date);
      Date.now = () => nativeNow() + 6 * 60 * 60 * 1000 + 1;
    })()`,
    1
  );
  await setSearchQuery(cdp, hub.sessionId, "descneedle");
  const an2State = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(async () => {
        const call = globalThis.__hubIndexFetches.find((item) => item.url === ${JSON.stringify(HUB_INDEX_SMALL_URL)});
        const stored = (await chrome.storage.local.get(${JSON.stringify(HUB_INDEX_CACHE_KEY)}))[${JSON.stringify(HUB_INDEX_CACHE_KEY)}];
        return call?.settled && stored?.fetchedAt > ${Date.now()}
          ? { fetches: globalThis.__hubIndexFetches.length, settled: call.settled, rows: stored.rows?.length }
          : null;
      })()`,
      1
    )
  );
  check("an2. the next search refetches after the six-hour TTL", an2State?.fetches === 1 && an2State.settled && an2State.rows === hubIndexSmallRows.length, JSON.stringify(an2State));

  await closeHubTargets(cdp);
  await evalIn(
    cdp,
    control.sessionId,
    `(async () => {
      await chrome.storage.local.remove(${JSON.stringify(HUB_INDEX_CACHE_KEY)});
      await chrome.storage.local.set({ [${JSON.stringify(HUB_INDEX_SETTINGS_KEY)}]: { sourceUrl: ${JSON.stringify(HUB_INDEX_MISSING_URL)} } });
      localStorage.removeItem('tabhub:layout');
    })()`
  );
  hub = await openHub(cdp, control, extensionId, { initScript: hubIndexSpy });
  await waitFor(() =>
    evalIn(cdp, hub.sessionId, "Boolean(document.querySelector('[data-entry-id=\"hub-ledger-normal\"]'))", 1)
  );
  await setSearchQuery(cdp, hub.sessionId, "ledgerneedle");
  await evalIn(
    cdp,
    hub.sessionId,
    "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
    1
  );
  const alState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const ledger = Boolean(document.querySelector('[data-entry-id="hub-ledger-normal"]'));
        const calls = globalThis.__hubIndexFetches.filter((item) => item.url === ${JSON.stringify(HUB_INDEX_MISSING_URL)});
        if (!ledger || calls.length !== 1 || !calls[0].settled) return null;
        document.querySelector('[data-testid="kind-tab-html"]')?.click();
        return true;
      })()`,
      1
    ),
    30000
  );
  const alSettledState = alState && await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const selected = document.querySelector('[data-testid="kind-tab-html"]')?.getAttribute('aria-selected');
        const ledger = Boolean(document.querySelector('[data-entry-id="hub-ledger-normal"]'));
        return selected === 'true' && ledger ? {
          ledger,
          fetches: globalThis.__hubIndexFetches.filter((item) => item.url === ${JSON.stringify(HUB_INDEX_MISSING_URL)}).length,
          settled: globalThis.__hubIndexFetches.find((item) => item.url === ${JSON.stringify(HUB_INDEX_MISSING_URL)})?.settled,
          band: Boolean(document.querySelector('[data-testid="band-hub-index"]')),
          ready: document.querySelector('[data-testid="hub-shell"]')?.dataset.ready,
          errors: globalThis.__hubIndexErrors.length
        } : null;
      })()`,
      1
    )
  );
  const alDiagnostic = alSettledState ?? await evalIn(
    cdp,
    hub.sessionId,
    `({
      ledger: Boolean(document.querySelector('[data-entry-id="hub-ledger-normal"]')),
      query: document.querySelector('[data-testid="hub-search"]')?.value,
      fetches: globalThis.__hubIndexFetches.filter((item) => item.url === ${JSON.stringify(HUB_INDEX_MISSING_URL)}),
      band: Boolean(document.querySelector('[data-testid="band-hub-index"]')),
      ready: document.querySelector('[data-testid="hub-shell"]')?.dataset.ready,
      errors: globalThis.__hubIndexErrors
    })`,
    1
  );
  check("al. a missing index silently omits only the hub band", alSettledState?.ledger && alSettledState.fetches === 1 && alSettledState.settled && !alSettledState.band && alSettledState.ready === "true" && alSettledState.errors === 0, JSON.stringify(alDiagnostic));

  await resetHubFixture(cdp, control.sessionId);
  const v151At = Date.now();
  const v151Pdf = fixtureEntry({
    id: "v151-pdf",
    url: "file:///C:/e2e/type-icons/Short.Report.PDF",
    kind: "pdf",
    title: "Short report",
    at: v151At
  });
  const v151Html = fixtureEntry({
    id: "v151-html",
    url: "file:///C:/e2e/type-icons/long-document.HTML",
    kind: "html",
    title: "A deliberately extreme title ".repeat(24),
    at: v151At - 1
  });
  const v151Web = fixtureEntry({
    id: "v151-web",
    url: `https://example.com/v151-favicon-${v151At}`,
    kind: "web",
    title: "Web fallback fixture",
    at: v151At - 2
  });
  const v151Entries = [v151Pdf, v151Html, v151Web];
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({
      ...${JSON.stringify(entryRecord(v151Entries))},
      'index:newtab': ${JSON.stringify(v151Entries)},
      [${JSON.stringify(HUB_INDEX_SETTINGS_KEY)}]: { sourceUrl: ${JSON.stringify(HUB_INDEX_SMALL_URL)} }
    })`
  );
  hub = await openHub(cdp, control, extensionId, { initScript: hubIndexSpyScript([HUB_INDEX_SMALL_URL]) });
  const v151IconState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const pdf = document.querySelector('[data-entry-id="v151-pdf"]');
        const html = document.querySelector('[data-entry-id="v151-html"]');
        const web = document.querySelector('[data-entry-id="v151-web"]');
        if (!pdf || !html || !web) return null;
        const pdfSvg = pdf.querySelector('svg[data-type-icon="pdf"]');
        const htmlSvg = html.querySelector('svg[data-type-icon="html"]');
        const resources = performance.getEntriesByType('resource').map((entry) => entry.name);
        return {
          pdfIcon: Boolean(pdfSvg),
          pdfSize: pdfSvg ? [pdfSvg.getBoundingClientRect().width, pdfSvg.getBoundingClientRect().height] : null,
          pdfViewBox: pdfSvg?.getAttribute('viewBox'),
          pdfPaths: pdfSvg ? [...pdfSvg.querySelectorAll('path')].map((path) => [path.getAttribute('d'), path.getAttribute('fill')]) : [],
          pdfText: pdfSvg?.querySelector('text')?.textContent,
          pdfTextSize: pdfSvg?.querySelector('text')?.getAttribute('font-size'),
          pdfFavicon: Boolean(pdf.querySelector('img[src*="/_favicon/"]')),
          htmlIcon: Boolean(htmlSvg),
          htmlSize: htmlSvg ? [htmlSvg.getBoundingClientRect().width, htmlSvg.getBoundingClientRect().height] : null,
          htmlViewBox: htmlSvg?.getAttribute('viewBox'),
          htmlPaths: htmlSvg ? [...htmlSvg.querySelectorAll('path')].map((path) => ({ d: path.getAttribute('d'), fill: path.getAttribute('fill'), stroke: path.getAttribute('stroke'), strokeWidth: path.getAttribute('stroke-width') })) : [],
          htmlFavicon: Boolean(html.querySelector('img[src*="/_favicon/"]')),
          localFaviconRequests: resources.filter((name) => name.includes('/_favicon/') && (name.includes(encodeURIComponent(${JSON.stringify(v151Pdf.url)})) || name.includes(encodeURIComponent(${JSON.stringify(v151Html.url)})))).length,
          webFavicon: Boolean(web.querySelector('img[src*="/_favicon/"]'))
        };
      })()`,
      1
    )
  );
  check(
    "ao. pdf rows use the inline PDF document icon without _favicon",
    v151IconState?.pdfIcon &&
      stableStringify(v151IconState.pdfSize) === stableStringify([15, 15]) &&
      v151IconState.pdfViewBox === "0 0 16 16" &&
      stableStringify(v151IconState.pdfPaths) === stableStringify([
        ["M3.2 1h5.4L13 5.4v9.1a.9.9 0 0 1-.9.9H3.2a.9.9 0 0 1-.9-.9V1.9a.9.9 0 0 1 .9-.9z", "#d93025"],
        ["M8.6 1v3.5a.9.9 0 0 0 .9.9H13z", "#f6aea9"]
      ]) &&
      v151IconState.pdfText === "PDF" && v151IconState.pdfTextSize === "5.2" &&
      !v151IconState.pdfFavicon && v151IconState.localFaviconRequests === 0,
    JSON.stringify(v151IconState)
  );
  check(
    "ap. html rows use the inline HTML document icon without _favicon",
    v151IconState?.htmlIcon &&
      stableStringify(v151IconState.htmlSize) === stableStringify([15, 15]) &&
      v151IconState.htmlViewBox === "0 0 16 16" &&
      v151IconState.htmlPaths[0]?.fill === "#12b5cb" &&
      v151IconState.htmlPaths[1]?.fill === "#a1e4ed" &&
      v151IconState.htmlPaths[2]?.d === "M6.1 8.3 4.7 10l1.4 1.7M9.5 8.3 10.9 10l-1.4 1.7" &&
      v151IconState.htmlPaths[2]?.stroke === "#fff" && v151IconState.htmlPaths[2]?.strokeWidth === "1.15" &&
      !v151IconState.htmlFavicon && v151IconState.localFaviconRequests === 0,
    JSON.stringify(v151IconState)
  );

  await evalIn(
    cdp,
    hub.sessionId,
    `document.querySelector('[data-entry-id="v151-web"] img.favicon')?.dispatchEvent(new Event('error'))`,
    1
  );
  const aqState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const globe = document.querySelector('[data-entry-id="v151-web"] svg[data-type-icon="web-fallback"]');
        const circle = globe?.querySelector('circle');
        const ellipse = globe?.querySelector('ellipse');
        const path = globe?.querySelector('path');
        const rect = globe?.getBoundingClientRect();
        return globe ? {
          size: [rect.width, rect.height],
          viewBox: globe.getAttribute('viewBox'),
          circle: [circle?.getAttribute('cx'), circle?.getAttribute('cy'), circle?.getAttribute('r'), circle?.getAttribute('stroke')],
          ellipse: [ellipse?.getAttribute('cx'), ellipse?.getAttribute('cy'), ellipse?.getAttribute('rx'), ellipse?.getAttribute('ry')],
          path: [path?.getAttribute('d'), path?.getAttribute('stroke'), path?.getAttribute('stroke-width')]
        } : null;
      })()`,
      1
    )
  );
  check(
    "aq. failed web favicons fall back to the inline globe",
    stableStringify(aqState?.size) === stableStringify([15, 15]) &&
      aqState?.viewBox === "0 0 16 16" &&
      stableStringify(aqState.circle) === stableStringify(["8", "8", "6.6", "#5f6368"]) &&
      stableStringify(aqState.ellipse) === stableStringify(["8", "8", "2.9", "6.6"]) &&
      stableStringify(aqState.path) === stableStringify(["M1.7 6h12.6M1.7 10h12.6", "#5f6368", "1.2"]),
    JSON.stringify(aqState)
  );

  const extensionState = await evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const pdf = document.querySelector('[data-entry-id="v151-pdf"]');
      const html = document.querySelector('[data-entry-id="v151-html"]');
      const web = document.querySelector('[data-entry-id="v151-web"]');
      const title = html.querySelector('.row-title');
      const ext = html.querySelector('.row-ext');
      const body = html.querySelector('.row-body');
      const titleRect = title.getBoundingClientRect();
      const extRect = ext.getBoundingClientRect();
      const bodyRect = body.getBoundingClientRect();
      const pdfTitleRect = pdf.querySelector('.row-title').getBoundingClientRect();
      const pdfExtRect = pdf.querySelector('.row-ext').getBoundingClientRect();
      return {
        pdf: pdf.querySelector('.row-ext')?.textContent,
        html: ext?.textContent,
        web: web.querySelector('.row-ext')?.textContent ?? null,
        longTitleClipped: title.scrollWidth > title.clientWidth,
        extWidth: extRect.width,
        extInside: extRect.right <= bodyRect.right + 0.5,
        shortTitleGap: pdfExtRect.left - pdfTitleRect.right
      };
    })()`
  );
  check("ar. only html and pdf rows show lowercase file extensions", extensionState?.pdf === ".pdf" && extensionState.html === ".html" && extensionState.web === null, JSON.stringify(extensionState));
  check("as. long titles ellipsize while the adjacent extension remains visible", extensionState?.longTitleClipped && extensionState.extWidth > 0 && extensionState.extInside && extensionState.shortTitleGap >= 3.5 && extensionState.shortTitleGap <= 4.5, JSON.stringify(extensionState));

  await setSearchQuery(cdp, hub.sessionId, "descneedle");
  const atState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const row = document.querySelector('[data-hub-index-id=${JSON.stringify(HUB_INDEX_FIXTURE_IDS.description)}]');
        const icon = row?.querySelector('svg[data-type-icon="html"]');
        const rect = icon?.getBoundingClientRect();
        return row ? { htmlIcon: Boolean(icon), size: rect ? [rect.width, rect.height] : null, fill: icon?.querySelector('path')?.getAttribute('fill'), favicon: Boolean(row.querySelector('img[src*="/_favicon/"]')) } : null;
      })()`,
      1
    )
  );
  check("at. hub-index rows use the inline HTML icon", atState?.htmlIcon && stableStringify(atState.size) === stableStringify([15, 15]) && atState.fill === "#12b5cb" && !atState.favicon, JSON.stringify(atState));

  const tokenState = await evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const root = getComputedStyle(document.documentElement);
      const css = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)).join('\\n').toLowerCase();
      return {
        html: root.getPropertyValue('--kind-html').trim().toLowerCase(),
        htmlLight: root.getPropertyValue('--kind-html-light').trim().toLowerCase(),
        pdfLight: root.getPropertyValue('--kind-pdf-light').trim().toLowerCase(),
        internal: root.getPropertyValue('--svc-internal').trim().toLowerCase(),
        oldHtmlCount: (css.match(/#1e8e3e/g) ?? []).length,
        htmlReferences: (css.match(/var\\(--kind-html\\)/g) ?? []).length
      };
    })()`
  );
  check("au. the HTML kind token is cyan with no rejected green left in CSS", tokenState?.html === "#12b5cb" && tokenState.oldHtmlCount === 0 && tokenState.htmlReferences >= 3, JSON.stringify(tokenState));
  check("av. internal service cyan is distinct and both light kind tokens exist", tokenState?.internal === "#00838f" && tokenState.internal !== tokenState.html && tokenState.htmlLight === "#a1e4ed" && tokenState.pdfLight === "#f6aea9", JSON.stringify(tokenState));

  await resetHubFixture(cdp, control.sessionId);
  const shortcutPinned = fixtureEntry({
    id: "v151-shortcut-pin",
    url: "file:///C:/e2e/type-icons/pinned.html",
    kind: "html",
    title: "Pinned shortcut",
    at: Date.now()
  });
  shortcutPinned.pinned = true;
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({ ...${JSON.stringify(entryRecord([shortcutPinned]))}, 'index:newtab': ${JSON.stringify([shortcutPinned])} })`
  );
  hub = await openHub(cdp, control, extensionId);
  const shortcutState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const row = document.querySelector('[data-testid="shortcut-strip"]');
        const bookmarks = document.querySelector('[data-testid="bookmark-strip"]');
        const pinned = document.querySelector('[data-testid="pinned-strip"]');
        if (!row || !bookmarks || !pinned) return null;
        const relation = bookmarks.compareDocumentPosition(pinned);
        return {
          sameParent: bookmarks.parentElement === row && pinned.parentElement === row,
          bookmarkBeforePinned: Boolean(relation & Node.DOCUMENT_POSITION_FOLLOWING),
          sameTop: Math.abs(bookmarks.getBoundingClientRect().top - pinned.getBoundingClientRect().top) < 1,
          height: row.getBoundingClientRect().height,
          gap: getComputedStyle(row).gap,
          bookmarkMaxWidth: getComputedStyle(bookmarks).maxWidth,
          bookmarkFlexGrow: getComputedStyle(bookmarks).flexGrow,
          pinnedFlexGrow: getComputedStyle(pinned).flexGrow,
          bookmarkOverflow: getComputedStyle(bookmarks.querySelector('[data-testid="bookmark-chips"]')).overflowX,
          pinnedOverflow: getComputedStyle(pinned.querySelector('.pinned-list')).overflowX,
          bookmarkHeading: bookmarks.querySelector('h2')?.textContent.trim(),
          pinnedHeading: pinned.querySelector('h1')?.textContent.trim()
        };
      })()`,
      1
    )
  );
  check("aw. bookmarks and pinned shortcuts share one row in that DOM order", shortcutState?.sameParent && shortcutState.bookmarkBeforePinned && shortcutState.sameTop && shortcutState.height === 28 && shortcutState.gap === "16px" && shortcutState.bookmarkMaxWidth === "45%" && shortcutState.bookmarkFlexGrow === "0" && shortcutState.pinnedFlexGrow === "1" && shortcutState.bookmarkOverflow === "auto" && shortcutState.pinnedOverflow === "auto" && shortcutState.bookmarkHeading === "⭐" && shortcutState.pinnedHeading === "📌", JSON.stringify(shortcutState));

  await evalIn(
    cdp,
    control.sessionId,
    `(async () => {
      const [root] = await chrome.bookmarks.getTree();
      const other = root.children?.find((node) => node.id === '2') ?? root.children?.find((node) => node.id !== '1' && !node.url);
      if (!other) throw new Error('other bookmarks folder not found');
      await chrome.bookmarks.move(${JSON.stringify(bookmarkFixture.folderId)}, { parentId: other.id });
      await chrome.bookmarks.move(${JSON.stringify(bookmarkFixture.directId)}, { parentId: other.id });
      return true;
    })()`
  );
  const axPinnedOnly = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `!document.querySelector('[data-testid="bookmark-strip"]') && Boolean(document.querySelector('[data-testid="pinned-strip"]')) && Boolean(document.querySelector('[data-testid="shortcut-strip"]'))`,
      1
    )
  );
  shortcutPinned.pinned = false;
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({ ...${JSON.stringify(entryRecord([shortcutPinned]))}, 'index:newtab': ${JSON.stringify([shortcutPinned])} })`
  );
  const axEmpty = await waitFor(() =>
    evalIn(cdp, hub.sessionId, `!document.querySelector('[data-testid="shortcut-strip"]')`, 1)
  );
  check("ax. empty shortcut blocks and the empty combined row are omitted", Boolean(axPinnedOnly) && Boolean(axEmpty), `pinnedOnly=${Boolean(axPinnedOnly)} empty=${Boolean(axEmpty)}`);
  await evalIn(
    cdp,
    control.sessionId,
    `(async () => {
      await chrome.bookmarks.move(${JSON.stringify(bookmarkFixture.folderId)}, { parentId: '1' });
      await chrome.bookmarks.move(${JSON.stringify(bookmarkFixture.directId)}, { parentId: '1' });
      return true;
    })()`
  );

  await resetHubFixture(cdp, control.sessionId);
  const actionOpenUrl = `https://example.com/v151-open-${Date.now()}`;
  await openTab(cdp, control.sessionId, actionOpenUrl);
  const actionOpen = await waitForEntry(cdp, control.sessionId, actionOpenUrl);
  const actionAt = Date.now();
  const actionRecent = fixtureEntry({
    id: "v151-action-recent",
    url: "file:///C:/e2e/actions/recent.html",
    kind: "html",
    title: "Recent action row",
    at: actionAt
  });
  const actionLater = fixtureEntry({
    id: "v151-action-later",
    url: "file:///C:/e2e/actions/later.pdf",
    kind: "pdf",
    title: "Later action row",
    at: actionAt - 30 * 24 * 60 * 60 * 1000
  });
  actionLater.visitCount = 1;
  actionLater.later = true;
  actionLater.laterAt = actionAt;
  const actionEntries = [actionRecent, actionLater];
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({ ...${JSON.stringify(entryRecord(actionEntries))}, 'index:newtab': ${JSON.stringify(actionEntries)} })`
  );
  hub = await openHub(cdp, control, extensionId);
  const actionIds = {
    open: actionOpen?.entry.id,
    recent: actionRecent.id,
    later: actionLater.id
  };
  const ayState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const ids = ${JSON.stringify(actionIds)};
        const state = {};
        for (const band of ['open', 'recent', 'later']) {
          const id = ids[band];
          const row = document.querySelector('[data-testid="row-' + band + '-' + id + '"]');
          const buttons = row ? [...row.querySelectorAll('.row-actions button')] : [];
          const actions = row?.querySelector('.row-actions');
          state[band] = {
            count: buttons.length,
            labels: buttons.map((button) => button.textContent.trim()),
            svgs: buttons.map((button) => button.querySelectorAll('svg').length),
            titles: buttons.map((button) => button.title),
            widths: buttons.map((button) => getComputedStyle(button).width),
            heights: buttons.map((button) => getComputedStyle(button).height),
            gap: actions ? getComputedStyle(actions).gap : null
          };
        }
        return state.open?.count === 3 && state.recent?.count === 4 && state.later?.count === 4 ? state : null;
      })()`,
      1
    )
  );
  check(
    "ay. every band keeps clock, pin, and remove while local files add reveal",
    ayState &&
      JSON.stringify(ayState.open.labels) === JSON.stringify(["", "", ""]) &&
      JSON.stringify(ayState.recent.labels) === JSON.stringify(["", "", "", ""]) &&
      JSON.stringify(ayState.later.labels) === JSON.stringify(["", "", "", ""]) &&
      ayState.open.svgs.every((count) => count === 1) &&
      ayState.recent.svgs.every((count) => count === 1) &&
      ayState.later.svgs.every((count) => count === 1) &&
      ayState.open.titles[1] === S.action.pin && ayState.open.titles[2] === S.action.remove &&
      ayState.recent.titles[1] === S.action.pin && ayState.recent.titles[2] === S.action.reveal && ayState.recent.titles[3] === S.action.remove &&
      ayState.later.titles[1] === S.action.pin && ayState.later.titles[2] === S.action.reveal && ayState.later.titles[3] === S.action.remove &&
      Object.values(ayState).every((item) => item.widths.every((width) => width === "20px") && item.heights.every((height) => height === "20px") && item.gap === "0px") &&
      ayState.open.titles[0] === S.action.later && ayState.recent.titles[0] === S.action.later && ayState.later.titles[0] === S.action.laterUndo,
    JSON.stringify(ayState)
  );

  const tabsBeforeRecentLater = await evalIn(cdp, control.sessionId, "chrome.tabs.query({}).then((tabs) => tabs.map((tab) => tab.id).sort((a, b) => a - b))");
  await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="later-${actionRecent.id}"]').click()`, 1);
  const azState = await waitFor(async () => {
    const stored = await evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.get('entry:${actionRecent.id}').then((got) => got['entry:${actionRecent.id}'])`,
      1
    );
    const moved = await evalIn(cdp, hub.sessionId, `Boolean(document.querySelector('[data-testid="row-later-${actionRecent.id}"]'))`, 1);
    return stored?.later && moved ? { stored, moved } : null;
  });
  const tabsAfterRecentLater = await evalIn(cdp, control.sessionId, "chrome.tabs.query({}).then((tabs) => tabs.map((tab) => tab.id).sort((a, b) => a - b))");
  check("az. recent clock moves the ledger row to later without closing a tab", azState?.stored.laterAt > 0 && stableStringify(tabsBeforeRecentLater) === stableStringify(tabsAfterRecentLater), `state=${JSON.stringify(azState)} before=${JSON.stringify(tabsBeforeRecentLater)} after=${JSON.stringify(tabsAfterRecentLater)}`);

  await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="later-${actionLater.id}"]').click()`, 1);
  const baState = await waitFor(async () => {
    const stored = await evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.get('entry:${actionLater.id}').then((got) => got['entry:${actionLater.id}'])`,
      1
    );
    const recent = await evalIn(cdp, hub.sessionId, `Boolean(document.querySelector('[data-testid="row-recent-${actionLater.id}"]'))`, 1);
    return stored && !stored.later && stored.laterAt === null && stored.visitCount >= 2 && stored.lastSeenAt > actionAt && recent
      ? { later: stored.later, laterAt: stored.laterAt, visitCount: stored.visitCount, lastSeenAt: stored.lastSeenAt, recent }
      : null;
  });
  check("ba. later clock restores even a one-visit old row to recent", Boolean(baState), JSON.stringify(baState));

  await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="pin-${actionLater.id}"]').click()`, 1);
  await leaveHubRows(cdp, hub.sessionId);
  const bbPinned = await waitFor(async () => {
    const stored = await evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.get('entry:${actionLater.id}').then((got) => got['entry:${actionLater.id}'])`,
      1
    );
    const visible = await evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        document.querySelector('[data-testid="hub-search"]')?.focus();
        const row = document.querySelector('[data-testid="row-recent-${actionLater.id}"]');
        const button = row?.querySelector('[data-testid="pin-${actionLater.id}"]');
        if (!row || !button) return null;
        const actions = button.closest('.row-actions');
        const rect = button.getBoundingClientRect();
        return {
          active: button.classList.contains('is-active'),
          pressed: button.getAttribute('aria-pressed'),
          title: button.title,
          opacity: getComputedStyle(button).opacity,
          visibility: getComputedStyle(button).visibility,
          parentOpacity: getComputedStyle(actions).opacity,
          parentVisibility: getComputedStyle(actions).visibility,
          rect: [rect.width, rect.height],
          hovered: row.matches(':hover'),
          focused: row.contains(document.activeElement)
        };
      })()`,
      1
    );
    return stored?.pinned && visible?.active && visible.pressed === "true" && visible.title === S.action.unpin && Number(visible.opacity) > 0 && Number(visible.parentOpacity) > 0 && visible.visibility === "visible" && visible.parentVisibility === "visible" && visible.rect[0] > 0 && visible.rect[1] > 0 && !visible.hovered && !visible.focused ? visible : null;
  });
  await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="pin-${actionLater.id}"]').click()`, 1);
  const bbUnpinned = await waitFor(() =>
    evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.get('entry:${actionLater.id}').then((got) => got['entry:${actionLater.id}']?.pinned === false)`,
      1
    )
  );
  check("bb. pin toggles ledger state and an active pin remains visible without hover", Boolean(bbPinned) && Boolean(bbUnpinned), `pinned=${JSON.stringify(bbPinned)} unpinned=${Boolean(bbUnpinned)}`);

  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.remove(${JSON.stringify([HUB_INDEX_CACHE_KEY, HUB_INDEX_SETTINGS_KEY])})`
  );
  await resetHubFixture(cdp, control.sessionId);
  const groupCloseUrls = [
    `https://example.com/v-group-a-${Date.now()}`,
    `https://example.com/v-group-b-${Date.now()}`
  ];
  const groupCloseTabIds = [];
  for (const url of groupCloseUrls) groupCloseTabIds.push(await openTab(cdp, control.sessionId, url));
  const groupCloseEntries = [];
  for (const url of groupCloseUrls) {
    groupCloseEntries.push(await waitForEntry(cdp, control.sessionId, url));
  }
  hub = await openHub(cdp, control, extensionId);
  const faviconState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const row = document.querySelector('[data-entry-id=${JSON.stringify(groupCloseEntries[0]?.entry.id)}]');
        const img = row?.querySelector('img.favicon');
        if (!img) return null;
        const src = new URL(img.src);
        const size = getComputedStyle(img);
        return { protocol: src.protocol, host: src.host, path: src.pathname, pageUrl: src.searchParams.get('pageUrl'), requestedSize: src.searchParams.get('size'), width: size.width, height: size.height };
      })()`,
      1
    )
  );
  check(
    "w. web favicon uses the extension _favicon API at size 32 and renders at 15px",
    faviconState?.protocol === "chrome-extension:" &&
      faviconState.host === extensionId &&
      faviconState.path === "/_favicon/" &&
      faviconState.pageUrl === groupCloseUrls[0] &&
      faviconState.requestedSize === "32" &&
      faviconState.width === "15px" &&
      faviconState.height === "15px",
    JSON.stringify(faviconState)
  );
  const undoBeforeGroupClose = await evalIn(
    cdp,
    control.sessionId,
    "chrome.storage.local.get('undo:lastClosed').then((got) => got['undo:lastClosed']?.ts ?? 0)"
  );
  await evalIn(
    cdp,
    hub.sessionId,
    `(() => {
      const row = document.querySelector('[data-entry-id=${JSON.stringify(groupCloseEntries[0]?.entry.id)}]');
      const group = row?.closest('.hub-group');
      const peer = group?.querySelector('[data-entry-id=${JSON.stringify(groupCloseEntries[1]?.entry.id)}]');
      if (!group || !peer) throw new Error('group-close fixture rows are not in one group');
      group.querySelector('.group-close-action').click();
    })()`
  );
  const groupClosed = await waitFor(() =>
    evalIn(
      cdp,
      control.sessionId,
      `(async () => {
        const gone = await Promise.all(${JSON.stringify(groupCloseTabIds)}.map((id) => chrome.tabs.get(id).then(() => false).catch(() => true)));
        const undo = (await chrome.storage.local.get('undo:lastClosed'))['undo:lastClosed'];
        return gone.every(Boolean) && undo?.ts > ${undoBeforeGroupClose} && undo.urls?.length === 2
          ? { urls: [...undo.urls].sort(), ts: undo.ts }
          : null;
      })()`,
      1
    )
  );
  check(
    "v. group close removes every tab after saving an undo snapshot",
    JSON.stringify(groupClosed?.urls) === JSON.stringify([...groupCloseUrls].sort()),
    JSON.stringify(groupClosed)
  );

  async function runV018LocalSearchTests() {
    await resetHubFixture(cdp, control.sessionId);
    const localOpenTabId = await openTab(cdp, control.sessionId, FILE_HTML);
    const localOpen = await waitForEntry(cdp, control.sessionId, FILE_HTML);
    const webTabUrl = `https://example.com/v018-web-${Date.now()}`;
    await openTab(cdp, control.sessionId, webTabUrl);
    const webOpen = await waitForEntry(cdp, control.sessionId, webTabUrl);
    if (!localOpen || !webOpen) throw new Error("v0.18 open-row fixtures were not catalogued");

    const revealAt = Date.now();
    const revealRecent = fixtureEntry({
      id: "v018-reveal-success",
      url: "file:///C:/e2e/%E8%B3%87%E6%96%99/My%20Report%23success.html",
      kind: "html",
      title: "Reveal success",
      at: revealAt
    });
    const revealLater = fixtureEntry({
      id: "v018-reveal-denied",
      url: "file:///C:/e2e/actions/denied.pdf",
      kind: "pdf",
      title: "Reveal denied",
      at: revealAt - 30 * 24 * 60 * 60 * 1000
    });
    revealLater.later = true;
    revealLater.laterAt = revealAt;
    const revealPinned = fixtureEntry({
      id: "v018-reveal-missing",
      url: "file:///C:/e2e/actions/missing.html",
      kind: "html",
      title: "Reveal missing",
      at: revealAt - 1000
    });
    revealPinned.pinned = true;
    const revealEntries = [revealRecent, revealLater, revealPinned];
    await evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.set({ ...${JSON.stringify(entryRecord(revealEntries))}, 'index:newtab': ${JSON.stringify(revealEntries)} })`
    );
    hub = await openHub(cdp, control, extensionId, {
      nativeScript: localSearchNativeMockScript({
        actStateByNeedle: { denied: "denied", missing: "not-found" }
      })
    });
    const revealIconState = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const ids = ${JSON.stringify({
            open: localOpen.entry.id,
            web: webOpen.entry.id,
            recent: revealRecent.id,
            later: revealLater.id,
            pinned: revealPinned.id
          })};
          const locate = (selector) => document.querySelector(selector);
          const open = locate('[data-testid="row-open-' + ids.open + '"] [data-testid="reveal-' + ids.open + '"]');
          const recent = locate('[data-testid="row-recent-' + ids.recent + '"] [data-testid="reveal-' + ids.recent + '"]');
          const later = locate('[data-testid="row-later-' + ids.later + '"] [data-testid="reveal-' + ids.later + '"]');
          const pinned = locate('[data-testid="pinned-strip"] [data-testid="pinned-reveal-' + ids.pinned + '"]');
          const web = locate('[data-testid="row-open-' + ids.web + '"] [data-testid="reveal-' + ids.web + '"]');
          const duplicateReveal = document.querySelectorAll('[data-testid="reveal-' + ids.pinned + '"]').length;
          if (!open || !recent || !later || !pinned) return null;
          return {
            open: Boolean(open.querySelector('svg')),
            recent: Boolean(recent.querySelector('svg')),
            later: Boolean(later.querySelector('svg')),
            pinned: Boolean(pinned.querySelector('svg')),
            pinnedTestId: pinned.getAttribute('data-testid'),
            duplicateReveal,
            web: Boolean(web),
            nativeInstalled: globalThis.__localNative?.installed,
            nativeErrors: globalThis.__localNative?.errors
          };
        })()`,
        1
      )
    );
    check(
      "v018-a. local html/pdf rows in all three bands and pinned strip show SVG reveal while web does not",
      revealIconState?.open && revealIconState.recent && revealIconState.later && revealIconState.pinned && !revealIconState.web && revealIconState.nativeInstalled && revealIconState.nativeErrors.length === 0
        && revealIconState.pinnedTestId === `pinned-reveal-${revealPinned.id}`
        && revealIconState.duplicateReveal <= 1,
      JSON.stringify(revealIconState)
    );

    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="row-recent-${revealRecent.id}"] [data-testid="reveal-${revealRecent.id}"]').click()`, 1);
    const revealedState = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const act = globalThis.__localNative.sent.find((message) => message.op === 'act' && message.path?.includes('#success.html'));
          const toast = document.querySelector('.toast')?.textContent;
          return act && toast?.includes(${JSON.stringify(S.toast.revealed(revealRecent.title))}) ? { act, toast, hosts: globalThis.__localNative.hostNames } : null;
        })()`,
        1
      )
    );
    check(
      "v018-b. reveal sends a decoded backslash path and reports success",
      revealedState?.act?.version === 1
        && revealedState.act.action === "reveal"
        && revealedState.act.path === "C:\\e2e\\資料\\My Report#success.html"
        && revealedState.hosts.includes("com.miyafcos.tabhub_localsearch"),
      JSON.stringify(revealedState)
    );

    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="row-later-${revealLater.id}"] [data-testid="reveal-${revealLater.id}"]').click()`, 1);
    const deniedToast = await waitFor(() => evalIn(cdp, hub.sessionId, `document.querySelector('.toast')?.textContent.includes(${JSON.stringify(S.toast.revealDenied)})`, 1));
    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="pinned-strip"] [data-testid="pinned-reveal-${revealPinned.id}"]').click()`, 1);
    const missingToast = await waitFor(() => evalIn(cdp, hub.sessionId, `document.querySelector('.toast')?.textContent.includes(${JSON.stringify(S.toast.revealMissing)})`, 1));
    check("v018-c. denied and not-found reveal responses use their exact toasts", Boolean(deniedToast) && Boolean(missingToast), `denied=${Boolean(deniedToast)} missing=${Boolean(missingToast)}`);

    await evalIn(cdp, control.sessionId, `chrome.tabs.remove(${localOpenTabId}).catch(() => undefined)`);
    await resetHubFixture(cdp, control.sessionId);
    const offlineEntry = fixtureEntry({
      id: "v018-offline-file",
      url: "file:///C:/e2e/offline/file.html",
      kind: "html",
      title: "Offline file"
    });
    await evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.set({ ...${JSON.stringify(entryRecord([offlineEntry]))}, 'index:newtab': ${JSON.stringify([offlineEntry])} })`
    );
    hub = await openHub(cdp, control, extensionId, {
      nativeScript: localSearchNativeMockScript({ disconnect: true })
    });
    await setSearchQuery(cdp, hub.sessionId, "offline");
    const offlineState = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const offline = document.querySelector('[data-testid="local-search-offline"]');
          const version = document.querySelector('[data-testid="footer-version"]');
          if (!offline || !version) return null;
          return {
            offline: offline.textContent,
            version: version.textContent,
            band: Boolean(document.querySelector('[data-testid="band-local-search"]')),
            errors: globalThis.__localNative.errors
          };
        })()`,
        1
      )
    );
    const offlineRevealReady = await waitFor(() =>
      evalIn(cdp, hub.sessionId, `Boolean(document.querySelector('[data-testid="reveal-${offlineEntry.id}"]'))`, 1)
    );
    if (offlineRevealReady) {
      await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="reveal-${offlineEntry.id}"]').click()`, 1);
    }
    const offlineToast = await waitFor(() => evalIn(cdp, hub.sessionId, `document.querySelector('.toast')?.textContent.includes(${JSON.stringify(S.toast.revealUnavailable)})`, 1));
    check(
      "v018-d. unavailable hides the band, shows offline beside the manifest version, and keeps reveal explanatory",
      offlineState?.offline === S.localSearch.offline
        && offlineState.version === `v${manifestVersion}`
        && !offlineState.band
        && offlineState.errors.length === 0
        && Boolean(offlineRevealReady)
        && Boolean(offlineToast),
      `${JSON.stringify(offlineState)} toast=${Boolean(offlineToast)}`
    );

    await resetHubFixture(cdp, control.sessionId);
    const localResult = (resultId, name, kind = "file", displayParent = "C:\\Local Search") => ({
      resultId,
      name,
      displayParent,
      kind,
      size: kind === "directory" ? null : 12 * 1024,
      modified: "2026-09-02T00:55:00Z",
      allowedActions: ["reveal"]
    });
    const firstPage = Array.from({ length: 20 }, (_, index) => {
      if (index === 0) return localResult("html-open", "open#me.html");
      if (index === 1) return localResult("directory-open", "Folder", "directory");
      return localResult(`page-${index}`, `document-${index}.txt`);
    });
    const secondPage = [localResult("page-20", "document-20.pdf"), localResult("page-21", "document-21.txt")];
    const searchScenario = {
      queries: {
        slowquery: { pages: [[localResult("slow-old", "old.txt")]], total: 1, delayMs: 1200 },
        pagequery: { pages: [firstPage, secondPage], total: 22 },
        zeroquery: { pages: [[]], total: 0 }
      }
    };
    hub = await openHub(cdp, control, extensionId, {
      nativeScript: localSearchNativeMockScript(searchScenario)
    });
    const slowStartedAt = await evalIn(cdp, hub.sessionId, "performance.now()", 1);
    await setSearchQuery(cdp, hub.sessionId, "slowquery");
    const slowSent = await waitFor(() =>
      evalIn(cdp, hub.sessionId, `globalThis.__localNative.sent.filter((message) => message.query === 'slowquery' && (message.op === 'search' || message.op === 'count')).length === 2`, 1)
    );
    const pageStartedAt = await evalIn(cdp, hub.sessionId, "performance.now()", 1);
    await setSearchQuery(cdp, hub.sessionId, "pagequery");
    const firstPageState = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const rows = document.querySelectorAll('[data-testid="band-rows-local-search"] [data-local-result-id]').length;
          const total = document.querySelector('[data-testid="band-count-local-search"]')?.textContent;
          const more = document.querySelector('[data-testid="local-more"]')?.textContent;
          const sent = globalThis.__localNative.sent;
          const pageMessages = sent.filter((message) => message.query === 'pagequery' && (message.op === 'search' || message.op === 'count'));
          const slowMessages = sent.filter((message) => message.query === 'slowquery' && (message.op === 'search' || message.op === 'count'));
          const cancels = sent.filter((message) => message.op === 'cancel');
          if (rows !== 20 || total !== '22' || pageMessages.length !== 2 || slowMessages.length !== 2 || cancels.length < 2) return null;
          return { rows, total, more, pageMessages, slowMessages, cancels };
        })()`,
        1
      ),
      15000,
      25
    );
    const slowRequestIds = new Set(firstPageState?.slowMessages.map((message) => message.requestId));
    const cancelledSlowIds = new Set(firstPageState?.cancels.map((message) => message.targetRequestId));
    check(
      "v018-e. debounce sends one search and count and a new term cancels both prior requests",
      Boolean(slowSent)
        && firstPageState?.pageMessages.filter((message) => message.op === "search").length === 1
        && firstPageState.pageMessages.filter((message) => message.op === "count").length === 1
        && firstPageState.pageMessages.every((message) => message.at - pageStartedAt >= 225)
        && firstPageState.slowMessages.every((message) => message.at - slowStartedAt >= 225)
        && [...slowRequestIds].every((requestId) => cancelledSlowIds.has(requestId)),
      JSON.stringify(firstPageState)
    );
    check(
      "v018-f. local band shows the exact count, first page, and remaining count",
      firstPageState?.rows === 20 && firstPageState.total === "22" && firstPageState.more === S.localSearch.more(2),
      JSON.stringify(firstPageState)
    );

    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="local-more"]').click()`, 1);
    const appendedState = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const rows = document.querySelectorAll('[data-testid="band-rows-local-search"] [data-local-result-id]').length;
          return rows === 22 ? { rows, more: Boolean(document.querySelector('[data-testid="local-more"]')) } : null;
        })()`,
        1
      )
    );
    check("v018-f2. more appends the second page", appendedState?.rows === 22 && !appendedState.more, JSON.stringify(appendedState));

    const tabsBeforeHtmlOpen = await evalIn(cdp, control.sessionId, "chrome.tabs.query({}).then((tabs) => tabs.map((tab) => tab.id))");
    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="local-row-html-open"]').click()`, 1);
    const openedHtml = await waitFor(() =>
      evalIn(
        cdp,
        control.sessionId,
        `chrome.tabs.query({}).then((tabs) => tabs.find((tab) => !${JSON.stringify(tabsBeforeHtmlOpen)}.includes(tab.id) && tab.url?.includes('/Local%20Search/open%23me.html'))?.url ?? null)`,
        1
      )
    );
    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="local-row-directory-open"]').click()`, 1);
    const directoryReveal = await waitFor(() =>
      evalIn(cdp, hub.sessionId, `globalThis.__localNative.sent.find((message) => message.op === 'act' && message.resultId === 'directory-open') ?? null`, 1)
    );
    check("v018-h. HTML opens a file URL while a directory row reveals by resultId", Boolean(openedHtml) && directoryReveal?.action === "reveal", `html=${openedHtml} directory=${JSON.stringify(directoryReveal)}`);

    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="band-toggle-local-search"]').click()`, 1);
    const collapsedLocal = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const saved = JSON.parse(localStorage.getItem('tabhub:layout'));
          const band = document.querySelector('[data-testid="band-local-search"]');
          return saved.collapsedBands?.includes('localSearch') && band?.dataset.collapsed === 'true' ? saved.collapsedBands : null;
        })()`,
        1
      )
    );
    check("v018-i. local band collapse persists in layout.collapsedBands", collapsedLocal?.includes("localSearch"), JSON.stringify(collapsedLocal));

    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="band-toggle-local-search"]').click()`, 1);
    await setSearchQuery(cdp, hub.sessionId, "zeroquery");
    const noneState = await waitFor(() =>
      evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="band-rows-local-search"]')?.textContent.includes(${JSON.stringify(S.localSearch.none)})`, 1)
    );
    check("v018-g. zero results render the none line", Boolean(noneState), String(noneState));

    await resetHubFixture(cdp, control.sessionId);
    hub = await openHub(cdp, control, extensionId, {
      nativeScript: localSearchNativeMockScript({ engineState: "config-missing" })
    });
    await setSearchQuery(cdp, hub.sessionId, "configquery");
    const configState = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const rows = document.querySelector('[data-testid="band-rows-local-search"]');
          return rows?.textContent.includes(${JSON.stringify(S.localSearch.needsConfig)})
            ? { text: rows.textContent, sent: globalThis.__localNative.sent }
            : null;
        })()`,
        1
      )
    );
    check(
      "v018-g2. config-missing renders the setup line without sending search/count",
      configState?.text.includes(S.localSearch.needsConfig)
        && !configState.sent.some((message) => message.op === "search" || message.op === "count"),
      JSON.stringify(configState)
    );

    await resetHubFixture(cdp, control.sessionId);
    hub = await openHub(cdp, control, extensionId, {
      nativeScript: localSearchNativeMockScript({
        helloDelayMs: 400,
        queries: {
          firstterm: { pages: [[localResult("first-hit", "first.txt")]], total: 1 },
          secondterm: { pages: [[localResult("second-hit", "second.txt")]], total: 1 }
        }
      })
    });
    await setSearchQuery(cdp, hub.sessionId, "firstterm");
    await new Promise((resolve) => setTimeout(resolve, 280));
    await setSearchQuery(cdp, hub.sessionId, "secondterm");
    const overlapState = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const sent = globalThis.__localNative.sent;
          const searches = sent.filter((message) => message.op === 'search');
          const counts = sent.filter((message) => message.op === 'count');
          const row = document.querySelector('[data-testid="local-row-second-hit"]');
          if (!row || searches.length < 1) return null;
          return {
            connections: globalThis.__localNative.connections,
            searchQueries: searches.map((message) => message.query),
            countQueries: counts.map((message) => message.query)
          };
        })()`,
        1
      ),
      15000,
      25
    );
    check(
      "v018-j. a second term during hello sends only the latest search/count (MED-1)",
      overlapState?.connections === 1
        && overlapState.searchQueries.filter((query) => query === "firstterm").length === 0
        && overlapState.searchQueries.filter((query) => query === "secondterm").length === 1
        && overlapState.countQueries.filter((query) => query === "firstterm").length === 0
        && overlapState.countQueries.filter((query) => query === "secondterm").length === 1,
      JSON.stringify(overlapState)
    );

    await resetHubFixture(cdp, control.sessionId);
    hub = await openHub(cdp, control, extensionId, {
      nativeScript: localSearchNativeMockScript({ engineState: "everything-not-running" })
    });
    await setSearchQuery(cdp, hub.sessionId, "engineaa");
    const engineError = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('[data-testid="band-rows-local-search"]')?.textContent.includes(${JSON.stringify(S.localSearch.error("everything-not-running"))})`,
        1
      )
    );
    await setSearchQuery(cdp, hub.sessionId, "enginebb");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await setSearchQuery(cdp, hub.sessionId, "enginecc");
    await new Promise((resolve) => setTimeout(resolve, 400));
    const engineState = await evalIn(
      cdp,
      hub.sessionId,
      `({
        connections: globalThis.__localNative.connections,
        hellos: globalThis.__localNative.sent.filter((message) => message.op === 'hello').length,
        searches: globalThis.__localNative.sent.filter((message) => message.op === 'search').length,
        text: document.querySelector('[data-testid="band-rows-local-search"]')?.textContent ?? ''
      })`,
      1
    );
    check(
      "v018-k. an unusable engine keeps one connection and prints the raw state (HGH-3 / CRT-1)",
      Boolean(engineError)
        && engineState?.connections === 1
        && engineState.hellos === 1
        && engineState.searches === 0
        && engineState.text.includes(S.localSearch.error("everything-not-running")),
      JSON.stringify(engineState)
    );

    await resetHubFixture(cdp, control.sessionId);
    hub = await openHub(cdp, control, extensionId, {
      nativeScript: localSearchNativeMockScript({
        actStateByNeedle: { "stale-id": "unknown-result" },
        queries: {
          pathretry: { pages: [[localResult("stale-id", "retry me.txt")]], total: 1 }
        }
      })
    });
    await setSearchQuery(cdp, hub.sessionId, "pathretry");
    const staleRow = await waitFor(() =>
      evalIn(cdp, hub.sessionId, `Boolean(document.querySelector('[data-testid="local-reveal-stale-id"]'))`, 1)
    );
    if (!staleRow) throw new Error("v018-l fixture row was not rendered");
    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="local-reveal-stale-id"]').click()`, 1);
    const pathRetryState = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const acts = globalThis.__localNative.sent.filter((message) => message.op === 'act');
          const toast = document.querySelector('.toast')?.textContent;
          if (acts.length < 2 || !toast?.includes(${JSON.stringify(S.toast.revealed("retry me.txt"))})) return null;
          return { acts, toast };
        })()`,
        1
      )
    );
    check(
      "v018-l. unknown-result retries reveal with the Windows path (HGH-1)",
      pathRetryState?.acts[0]?.resultId === "stale-id"
        && pathRetryState.acts[1]?.path === "C:\\Local Search\\retry me.txt"
        && pathRetryState.acts[1]?.action === "reveal",
      JSON.stringify(pathRetryState)
    );

    await resetHubFixture(cdp, control.sessionId);
    hub = await openHub(cdp, control, extensionId, {
      nativeScript: localSearchNativeMockScript({
        cancelDelayMs: 400,
        queries: {
          pagequery: { pages: [firstPage, secondPage], total: 22, moreDelayMs: 800 },
          zeroquery: { pages: [[]], total: 0, delayMs: 400 }
        }
      })
    });
    await setSearchQuery(cdp, hub.sessionId, "pagequery");
    const moreReady = await waitFor(() =>
      evalIn(cdp, hub.sessionId, `Boolean(document.querySelector('[data-testid="local-more"]'))`, 1)
    );
    if (!moreReady) throw new Error("v018-m more control was not rendered");
    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="local-more"]').click()`, 1);
    await setSearchQuery(cdp, hub.sessionId, "zeroquery");
    const cancelledSamples = [];
    const noneText = S.localSearch.none;
    const pollDeadline = Date.now() + 4000;
    let sawNone = false;
    let noneHeldFrom = 0;
    while (Date.now() < pollDeadline) {
      const text = await evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('[data-testid="band-rows-local-search"]')?.textContent ?? ''`,
        1
      );
      cancelledSamples.push(text);
      if (String(text).includes("cancelled")) break;
      if (String(text).includes(noneText)) {
        sawNone = true;
        if (!noneHeldFrom) noneHeldFrom = Date.now();
        else if (Date.now() - noneHeldFrom >= 500) break;
      } else {
        noneHeldFrom = 0;
      }
      await sleep(25);
    }
    check(
      "v018-m. page-add cancellation does not paint cancelled onto the next query (HGH-2)",
      sawNone && cancelledSamples.every((text) => !String(text).includes("cancelled")),
      JSON.stringify({ sawNone, samples: cancelledSamples })
    );
  }

  async function runV019CloseAllTests() {
    await resetHubFixture(cdp, control.sessionId);
    hub = await openHub(cdp, control, extensionId);
    await setTabstripScope(cdp, hub.sessionId, "all");
    const v019EmptyToolbar = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const actions = document.querySelector('.tabstrip-actions');
          const buttons = [...(actions?.querySelectorAll(':scope > button') ?? [])];
          const closeAll = document.querySelector('[data-testid="tabstrip-close-all"]');
          if (!actions || buttons.length !== 4 || !closeAll) return null;
          if (closeAll.title !== ${JSON.stringify(S.tabstrip.nothingToCloseAll(S.kind.all))}) return null;
          return {
            order: [...actions.children].map((child) => child.dataset.testid || (child.classList.contains('tabstrip-scope') ? '.tabstrip-scope' : child.tagName)),
            closeAll: {
              text: closeAll.textContent.trim(),
              title: closeAll.title.trim(),
              ariaLabel: (closeAll.getAttribute('aria-label') ?? '').trim(),
              svgCount: closeAll.querySelectorAll(':scope > svg').length,
              disabled: closeAll.disabled,
              state: closeAll.dataset.state
            }
          };
        })()`,
        1
      )
    );
    check(
      "v019-a. close-all is the fourth icon-only button with the scoped title",
      stableStringify(v019EmptyToolbar?.order) === stableStringify([
        "tabstrip-collapse",
        "tabstrip-expand",
        "tabstrip-close-duplicates",
        "tabstrip-close-all",
        ".tabstrip-scope"
      ])
        && v019EmptyToolbar.closeAll.text === ""
        && v019EmptyToolbar.closeAll.svgCount === 1
        && v019EmptyToolbar.closeAll.disabled === true
        && v019EmptyToolbar.closeAll.state === "disabled"
        && v019EmptyToolbar.closeAll.title === S.tabstrip.nothingToCloseAll(S.kind.all)
        && v019EmptyToolbar.closeAll.ariaLabel === v019EmptyToolbar.closeAll.title,
      JSON.stringify(v019EmptyToolbar)
    );

    await resetHubFixture(cdp, control.sessionId);
    const v019At = Date.now();
    const v019KeepUrl = `https://example.com/v019-keep-${v019At}`;
    const v019CloseUrl = `${tabFixtureOrigin}/v019-close-${v019At}.html`;
    const v019CloseUrlB = `${tabFixtureOrigin}/v019-close-b-${v019At}.html`;
    const v019PinnedUrl = `${tabFixtureOrigin}/v019-pinned-${v019At}.html`;
    const v019CloseTab = await openTab(cdp, control.sessionId, v019CloseUrl);
    const v019CloseTabB = await openTab(cdp, control.sessionId, v019CloseUrlB);
    const v019PinnedTab = await openTab(cdp, control.sessionId, v019PinnedUrl);
    await evalIn(cdp, control.sessionId, `chrome.tabs.update(${v019PinnedTab}, { pinned: true })`, 1);
    const v019ExtraHub = await evalIn(
      cdp,
      control.sessionId,
      `chrome.tabs.create({ url: chrome.runtime.getURL('src/newtab/index.html'), active: false }).then((tab) => tab.id)`,
      1
    );
    hub = await openHub(cdp, control, extensionId);
    await setTabstripScope(cdp, hub.sessionId, "all");
    const v019HubTabId = await evalIn(cdp, hub.sessionId, "chrome.tabs.getCurrent().then((tab) => tab.id)", 1);
    const v019Ready = await waitFor(async () => {
      const tabsReady = await evalIn(cdp, control.sessionId, `(async () => {
        const closeTabs = ${JSON.stringify([v019CloseTab, v019CloseTabB])};
        const ids = [...closeTabs, ${v019PinnedTab}, ${v019ExtraHub}];
        const tabs = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
        if (!tabs.every((tab) => tab.status === "complete" && !tab.pendingUrl && !tab.active)) return false;
        const editing = await Promise.all(closeTabs.map((id) =>
          chrome.tabs.sendMessage(id, { type: "quick-edit:status" }).then((reply) => reply?.editing).catch(() => null)
        ));
        return editing.every((value) => value === false);
      })()`, 1);
      return tabsReady && evalIn(cdp, hub.sessionId,
        `document.querySelector('[data-testid="tabstrip-close-all"]')?.disabled === false`, 1);
    });
    if (!v019Ready) throw new Error("v019-b tab fixtures did not become ready");
    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="tabstrip-close-all"]').click()`, 1);
    let v019Observed;
    const v019Closed = await waitFor(async () => {
      v019Observed = await evalIn(
        cdp,
        control.sessionId,
        `(async () => {
          const closeGone = await chrome.tabs.get(${v019CloseTab}).then(() => false).catch(() => true);
          const pinned = await chrome.tabs.get(${v019PinnedTab}).then((tab) => tab.pinned).catch(() => false);
          const hubPresent = await chrome.tabs.get(${v019HubTabId}).then(() => true).catch(() => false);
          const extraGone = await chrome.tabs.get(${v019ExtraHub}).then(() => false).catch(() => true);
          const all = await chrome.storage.local.get(null);
          const closeSets = Object.entries(all).filter(([key]) => key.startsWith('closeset:')).map(([, value]) => value);
          const undo = all['undo:lastClosed'];
          return { closeGone, pinned, hubPresent, extraGone, closeSets, undo };
        })()`,
        1
      );
      const current = v019Observed;
      return current?.closeGone && current.pinned && current.hubPresent && current.extraGone && current.closeSets.length === 1
        ? current : null;
    });
    const v019Set = v019Closed?.closeSets?.[0];
    const v019Block = v019Set
      ? await waitFor(() =>
        evalIn(
          cdp,
          hub.sessionId,
          `(() => {
            const band = document.querySelector('[data-testid="band-recent"]');
            const block = document.querySelector('[data-testid="closeset-${v019Set.id}"]');
            if (!band || !block) return null;
            const first = band.querySelector('[data-testid="close-set-list"] > .close-set-block');
            return {
              firstId: first?.dataset.closeSetId ?? null,
              heading: (block.querySelector('.close-set-title')?.textContent ?? '').replace(/\\s+/g, ' ').trim(),
              expanded: block.dataset.expanded
            };
          })()`,
          1
        )
      )
      : null;
    const expectedTime = `${String(new Date(v019Set?.at ?? v019At).getHours()).padStart(2, "0")}:${String(new Date(v019Set?.at ?? v019At).getMinutes()).padStart(2, "0")}`;
    check(
      "v019-b. close-all keeps hub and pinned tabs, saves a closeset, and shows it first in recent",
      Boolean(v019Ready)
        && v019Closed?.closeGone
        && v019Closed?.pinned
        && v019Closed?.hubPresent
        && v019Closed?.extraGone
        && v019Closed?.undo?.label === "全閉じ"
        && v019Set?.items?.some((item) => item.url === v019CloseUrl)
        && v019Block?.firstId === v019Set?.id
        && v019Block?.expanded === "false"
        && String(v019Block?.heading).includes(S.closeSet.heading(expectedTime, v019Set?.items?.length ?? 0)),
      JSON.stringify({ v019Closed, v019Block, expectedTime, observed: v019Closed ? undefined : v019Observed })
    );
    if (!v019Set) throw new Error("v019-b close set missing");

    const v019Expanded = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const block = document.querySelector('[data-testid="closeset-${v019Set.id}"]');
          const toggle = document.querySelector('[data-testid="closeset-toggle-${v019Set.id}"]');
          if (!block || !toggle) return null;
          if (block.dataset.expanded !== 'true') toggle.click();
          const rows = [...block.querySelectorAll('.hub-row')];
          if (!rows.length) return null;
          if (!block.querySelector('[data-testid^="remove-"]')) return null;
          const pin = block.querySelector('[data-testid^="pin-"]');
          if (pin) pin.click();
          return {
            rowCount: rows.length,
            actions: [...block.querySelectorAll('.row-actions button')].map((button) => button.dataset.testid ?? ''),
            hasLater: Boolean(block.querySelector('[data-testid^="later-"]')),
            hasPin: Boolean(block.querySelector('[data-testid^="pin-"]'))
          };
        })()`,
        1
      )
    );
    const v019CsAfterPin = await evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.get(['index:newtab', 'index:panel']).then((got) => {
        const ids = [...(got['index:newtab'] ?? []), ...(got['index:panel'] ?? [])]
          .map((entry) => entry && entry.id)
          .filter((id) => typeof id === 'string' && id.startsWith('cs'));
        return ids;
      })`,
      1
    );
    const v019RowClick = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const block = document.querySelector('[data-testid="closeset-${v019Set.id}"]');
          const row = block?.querySelector('.hub-row');
          if (!block || !row) return null;
          row.click();
          return true;
        })()`,
        1
      )
    );
    const v019AfterFirst = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const block = document.querySelector('[data-testid="closeset-${v019Set.id}"]');
          const rows = block?.querySelectorAll('.hub-row').length ?? 0;
          const before = ${v019Expanded?.rowCount ?? 0};
          if (before <= 1) return block ? null : { present: false, rows: 0 };
          if (block && rows === before - 1) return { present: true, rows };
          if (!block && before > 1) return { present: false, rows: 0 };
          return null;
        })()`,
        1
      )
    );
    if (v019AfterFirst?.present) {
      await evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const block = document.querySelector('[data-testid="closeset-${v019Set.id}"]');
          for (const row of [...(block?.querySelectorAll('.hub-row') ?? [])]) row.click();
          return true;
        })()`,
        1
      );
    }
    const v019RowGone = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const block = document.querySelector('[data-testid="closeset-${v019Set.id}"]');
          return block ? null : { present: false, rows: 0 };
        })()`,
        1
      )
    );
    const v019CsAfterOpen = await evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.get(['index:newtab', 'index:panel']).then((got) => {
        const ids = [...(got['index:newtab'] ?? []), ...(got['index:panel'] ?? [])]
          .map((entry) => entry && entry.id)
          .filter((id) => typeof id === 'string' && id.startsWith('cs'));
        return ids;
      })`,
      1
    );
    check(
      "v019-c. opening a close-set row removes it, and emptying the set removes the block",
      Boolean(v019Expanded)
        && v019Expanded.hasLater === false
        && v019Expanded.hasPin === false
        && !v019Expanded.actions.some((id) => id.startsWith("later-") || id.startsWith("pin-"))
        && Array.isArray(v019CsAfterPin) && v019CsAfterPin.length === 0
        && Boolean(v019RowClick)
        && v019AfterFirst
        && (v019Expanded.rowCount <= 1 || v019AfterFirst.present === true)
        && v019RowGone?.present === false
        && Array.isArray(v019CsAfterOpen) && v019CsAfterOpen.length === 0,
      JSON.stringify({ v019Expanded, v019CsAfterPin, v019RowClick, v019AfterFirst, v019RowGone, v019CsAfterOpen })
    );

    await resetHubFixture(cdp, control.sessionId);
    const v019DismissUrl = `${tabFixtureOrigin}/v019-dismiss-${Date.now()}.html`;
    hub = await openHub(cdp, control, extensionId);
    await setTabstripScope(cdp, hub.sessionId, "all");
    const v019HubWindow = await evalIn(
      cdp,
      hub.sessionId,
      "chrome.tabs.getCurrent().then((tab) => ({ id: tab.id, windowId: tab.windowId }))",
      1
    );
    const v019DismissTab = await evalIn(
      cdp,
      control.sessionId,
      `chrome.tabs.create({ url: ${JSON.stringify(v019DismissUrl)}, windowId: ${v019HubWindow.windowId}, active: false }).then((tab) => tab.id)`,
      1
    );
    const v019DismissReady = await waitFor(async () => {
      const loaded = await evalIn(cdp, control.sessionId,
        `chrome.tabs.get(${v019DismissTab}).then((tab) => tab.status === "complete" && !tab.pendingUrl)`, 1);
      return loaded && evalIn(cdp, hub.sessionId,
        `document.querySelector('[data-testid="tabstrip-close-all"]')?.disabled === false`, 1);
    });
    if (!v019DismissReady) throw new Error(`v019-d close-all stayed disabled hub=${JSON.stringify(v019HubWindow)} tab=${v019DismissTab}`);
    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="tabstrip-close-all"]').click()`, 1);
    const v019DismissStored = await waitFor(() =>
      evalIn(
        cdp,
        control.sessionId,
        `chrome.storage.local.get(null).then((all) => {
          const ids = Object.keys(all).filter((key) => key.startsWith('closeset:')).map((key) => key.slice('closeset:'.length));
          return ids[0] ?? null;
        })`,
        1
      )
    );
    if (!v019DismissStored) throw new Error("v019-d close set was not saved");
    await evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const band = document.querySelector('[data-testid="band-recent"]');
        if (band?.dataset.collapsed === 'true') document.querySelector('[data-testid="band-toggle-recent"]')?.click();
        return true;
      })()`,
      1
    );
    const v019DismissId = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('[data-testid="closeset-${v019DismissStored}"]')?.dataset.closeSetId ?? null`,
        1
      )
    );
    if (!v019DismissId) throw new Error(`v019-d close set block was not rendered stored=${v019DismissStored}`);
    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="closeset-dismiss-${v019DismissId}"]')?.click()`, 1);
    const v019Dismissed = await waitFor(() =>
      evalIn(cdp, hub.sessionId, `!document.querySelector('[data-testid="closeset-${v019DismissId}"]')`, 1)
    );
    const v019UndoReady = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const toast = document.querySelector('.toast > span')?.textContent ?? '';
          const undo = document.querySelector('[data-testid="toast-undo"]');
          return toast.includes(${JSON.stringify(S.toast.closeSetDismissed)}) && undo ? true : null;
        })()`,
        1
      )
    );
    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="toast-undo"]')?.click()`, 1);
    const v019Restored = await waitFor(() =>
      evalIn(cdp, hub.sessionId, `Boolean(document.querySelector('[data-testid="closeset-${v019DismissId}"]'))`, 1)
    );
    if (!v019UndoReady) throw new Error("v019-d undo control was not rendered");
    check(
      "v019-d. dismissing a close set is undone from the toast",
      v019DismissId === v019DismissStored && Boolean(v019Dismissed) && Boolean(v019Restored),
      JSON.stringify({ v019DismissId, v019DismissStored, v019Dismissed, v019Restored, closedTab: v019DismissTab })
    );

    await resetHubFixture(cdp, control.sessionId);
    const v019DupUrl = `${tabFixtureOrigin}/v019-dup-${Date.now()}.html`;
    const v019DupA = await openTab(cdp, control.sessionId, v019DupUrl);
    const v019DupB = await openTab(cdp, control.sessionId, v019DupUrl);
    const v019DupExtraHub = await evalIn(
      cdp,
      control.sessionId,
      `chrome.tabs.create({ url: 'chrome://newtab/', active: false }).then((tab) => tab.id)`,
      1
    );
    hub = await openHub(cdp, control, extensionId);
    const v019DupHubId = await evalIn(cdp, hub.sessionId, "chrome.tabs.getCurrent().then((tab) => tab.id)", 1);
    await waitFor(() =>
      evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="tabstrip-close-duplicates"]')?.disabled === false`, 1)
    );
    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="tabstrip-close-duplicates"]').click()`, 1);
    const v019DupSweep = await waitFor(() =>
      evalIn(
        cdp,
        control.sessionId,
        `(async () => {
          const extraGone = await chrome.tabs.get(${v019DupExtraHub}).then(() => false).catch(() => true);
          const hubPresent = await chrome.tabs.get(${v019DupHubId}).then(() => true).catch(() => false);
          return extraGone && hubPresent ? { extraGone, hubPresent } : null;
        })()`,
        1
      )
    );
    check(
      "v019-e. close-duplicates also sweeps other hub pages and keeps the current hub",
      Boolean(v019DupSweep?.extraGone) && Boolean(v019DupSweep?.hubPresent),
      JSON.stringify({ v019DupSweep, v019DupA, v019DupB })
    );

    await resetHubFixture(cdp, control.sessionId);
    const v019PinEntry = fixtureEntry({
      id: "v019-pin-state",
      url: `https://example.com/v019-pin-state-${Date.now()}`,
      title: "v019 pin state",
      at: Date.now()
    });
    v019PinEntry.pinned = true;
    await evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.set({ ...${JSON.stringify(entryRecord([v019PinEntry]))}, 'index:newtab': ${JSON.stringify([v019PinEntry])} })`
    );
    hub = await openHub(cdp, control, extensionId);
    const v019States = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const pin = document.querySelector('[data-testid="pin-v019-pin-state"]');
          const closeAll = document.querySelector('[data-testid="tabstrip-close-all"]');
          if (!pin || !closeAll) return null;
          return { pin: pin.dataset.state, closeAll: closeAll.dataset.state, closeAllDisabled: closeAll.disabled };
        })()`,
        1
      )
    );
    check(
      "v019-f. data-state is on for a pinned row and disabled for close-all with zero targets",
      v019States?.pin === "on" && v019States?.closeAll === "disabled" && v019States?.closeAllDisabled === true,
      JSON.stringify(v019States)
    );

    const v019Emoji = await evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const buttons = [...document.querySelectorAll('.hub-row .row-actions button')];
        return buttons.map((button) => ({
          testid: button.dataset.testid,
          text: button.textContent.trim(),
          svg: button.querySelectorAll('svg').length
        }));
      })()`,
      1
    );
    check(
      "v019-g. row action buttons have no emoji text, only SVG",
      Array.isArray(v019Emoji) && v019Emoji.length > 0 && v019Emoji.every((button) => button.text === "" && button.svg >= 1),
      JSON.stringify(v019Emoji)
    );

    await resetHubFixture(cdp, control.sessionId);
    const v019Now = Date.now();
    await evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.set({
        'closeset:old14': {
          id: 'old14',
          at: ${v019Now - 15 * 24 * 60 * 60 * 1000},
          kind: 'all',
          name: '全閉じ 00:00',
          items: [{ url: 'https://example.com/old14', title: 'old14', kind: 'web', group: 'example.com' }],
          reopenedUrls: []
        },
        'closeset:fresh14': {
          id: 'fresh14',
          at: ${v019Now},
          kind: 'all',
          name: '全閉じ 12:00',
          items: [{ url: 'https://example.com/fresh14', title: 'fresh14', kind: 'web', group: 'example.com' }],
          reopenedUrls: []
        }
      })`
    );
    hub = await openHub(cdp, control, extensionId);
    const v019Prune = await waitFor(() =>
      evalIn(
        cdp,
        control.sessionId,
        `chrome.storage.local.get(null).then((all) => {
          const ids = Object.keys(all).filter((key) => key.startsWith('closeset:')).map((key) => key.slice('closeset:'.length));
          return ids.includes('fresh14') && !ids.includes('old14') ? ids : null;
        })`,
        1
      )
    );
    check(
      "v019-h. close sets older than 14 days are pruned on hub startup",
      Array.isArray(v019Prune) && v019Prune.includes("fresh14") && !v019Prune.includes("old14"),
      JSON.stringify(v019Prune)
    );
  }

  async function runV020HoverPathFaviconTests() {
    await resetHubFixture(cdp, control.sessionId);
    const v020At = Date.now();
    const v020LeftUrl = `https://example.com/v020-left-${v020At}`;
    const v020RightUrl = `https://example.com/v020-right-${v020At}`;
    const v020Left = fixtureEntry({
      id: "v020-preview-left",
      url: v020LeftUrl,
      title: "V020 left",
      at: v020At
    });
    const v020Right = fixtureEntry({
      id: "v020-preview-right",
      url: v020RightUrl,
      title: "V020 right",
      at: v020At - 1
    });
    await evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.set({ ...${JSON.stringify(entryRecord([v020Left, v020Right]))}, 'index:newtab': ${JSON.stringify([v020Left, v020Right])} })`
    );
    hub = await openHub(cdp, control, extensionId);
    const v020RowsReady = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const left = document.querySelector('[data-entry-id="v020-preview-left"]');
          const right = document.querySelector('[data-entry-id="v020-preview-right"]');
          if (!left || !right) return null;
          left.style.position = 'fixed';
          left.style.left = '40px';
          left.style.top = '180px';
          left.style.width = '280px';
          left.style.zIndex = '10';
          right.style.position = 'fixed';
          right.style.left = '360px';
          right.style.top = '180px';
          right.style.width = '280px';
          right.style.zIndex = '5';
          return true;
        })()`,
        1
      ),
      15000,
      25
    );
    const hoveredLeft = v020RowsReady && await hoverEntry(cdp, hub.sessionId, "v020-preview-left");
    const leftCard = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('[data-testid="preview-card"]')?.dataset.previewEntryId === 'v020-preview-left' ? true : null`,
        1
      ),
      15000,
      25
    );
    const clickThrough = leftCard && await evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const card = document.querySelector('[data-testid="preview-card"]');
        const right = document.querySelector('[data-entry-id="v020-preview-right"]');
        if (!card || !right) return null;
        const cardRect = card.getBoundingClientRect();
        const rightRect = right.getBoundingClientRect();
        const x = rightRect.left + rightRect.width / 2;
        const y = rightRect.top + rightRect.height / 2;
        const overlaps = x >= cardRect.left && x <= cardRect.right && y >= cardRect.top && y <= cardRect.bottom;
        const hit = document.elementFromPoint(x, y);
        const row = hit instanceof Element ? hit.closest('[data-entry-id]') : null;
        if (overlaps && row) {
          hit.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y, view: window }));
        }
        return {
          overlaps,
          hitTestId: hit instanceof Element ? hit.getAttribute('data-testid') : null,
          hitTag: hit instanceof Element ? hit.tagName : null,
          fromPointId: row?.dataset.entryId ?? null
        };
      })()`,
      1
    );
    const openedRightTab = clickThrough?.fromPointId === "v020-preview-right" && await waitFor(() =>
      evalIn(
        cdp,
        control.sessionId,
        `chrome.tabs.query({ url: ${JSON.stringify(v020RightUrl)} }).then((tabs) => tabs.length ? tabs.length : null)`,
        1
      ),
      15000,
      25
    );
    check(
      "v020-a. preview card does not capture clicks on the row beneath it",
      Boolean(hoveredLeft) &&
        Boolean(leftCard) &&
        clickThrough?.overlaps &&
        clickThrough.fromPointId === "v020-preview-right" &&
        Boolean(openedRightTab),
      JSON.stringify({ clickThrough, openedRightTab })
    );

    await hoverEntry(cdp, hub.sessionId, "v020-preview-left");
    await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('[data-testid="preview-card"]')?.dataset.previewEntryId === 'v020-preview-left' ? true : null`,
        1
      ),
      15000,
      25
    );
    await leaveHubRows(cdp, hub.sessionId);
    const hiddenAfterLeave = await waitFor(() =>
      evalIn(cdp, hub.sessionId, "!document.querySelector('[data-testid=\"preview-card\"]')", 1),
      200,
      25
    );
    await hoverEntry(cdp, hub.sessionId, "v020-preview-left");
    const cardForStay = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const card = document.querySelector('[data-testid="preview-card"]');
          if (card?.dataset.previewEntryId !== 'v020-preview-left') return null;
          const rect = card.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + Math.min(24, rect.height / 2) };
        })()`,
        1
      ),
      15000,
      25
    );
    if (cardForStay) {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cardForStay.x, y: cardForStay.y }, hub.sessionId);
    }
    const goneAfterCardMove = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('[data-testid="preview-card"]')?.dataset.previewEntryId !== 'v020-preview-left'`,
        1
      ),
      200,
      25
    );
    check(
      "v020-b. leaving a row hides the preview within 200ms and moving onto the card does not keep it",
      Boolean(hiddenAfterLeave) && Boolean(cardForStay) && Boolean(goneAfterCardMove),
      JSON.stringify({ hiddenAfterLeave, cardForStay, goneAfterCardMove })
    );

    await leaveHubRows(cdp, hub.sessionId);
    await evalIn(
      cdp,
      hub.sessionId,
      `document.querySelector('[data-entry-id="v020-preview-left"]')?.focus()`,
      1
    );
    const keyboardShown = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('[data-testid="preview-card"]')?.dataset.previewEntryId === 'v020-preview-left' ? true : null`,
        1
      ),
      15000,
      25
    );
    const keyboardPreviewState = keyboardShown && await evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const row = document.querySelector('[data-entry-id="v020-preview-left"]');
        const other = document.querySelector('[data-entry-id="v020-preview-right"]');
        const search = document.querySelector('[data-testid="hub-search"]');
        search?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
        const afterElsewhere = document.querySelector('[data-testid="preview-card"]')?.dataset.previewEntryId === 'v020-preview-left';
        other?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
        const afterOtherRow = document.querySelector('[data-testid="preview-card"]')?.dataset.previewEntryId === 'v020-preview-left';
        row?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
        const afterOwnRow = document.querySelector('[data-testid="preview-card"]')?.dataset.previewEntryId === 'v020-preview-left';
        return {
          afterElsewhere,
          afterOtherRow,
          afterOwnRow,
          focused: document.activeElement === row
        };
      })()`,
      1
    );
    check(
      "v020-l1. a keyboard-opened preview is not closed by mouseout of its row or elsewhere",
      Boolean(keyboardShown) &&
        Boolean(keyboardPreviewState?.afterElsewhere) &&
        Boolean(keyboardPreviewState.afterOtherRow) &&
        Boolean(keyboardPreviewState.afterOwnRow) &&
        Boolean(keyboardPreviewState.focused),
      JSON.stringify({ keyboardShown, keyboardPreviewState })
    );

    await resetHubFixture(cdp, control.sessionId);
    const v020Dir = {
      resultId: "v020-dir-open",
      name: "Reports",
      displayParent: "C:\\Users\\demo",
      kind: "directory",
      size: null,
      modified: "2026-09-02T00:55:00Z",
      allowedActions: ["reveal", "open"]
    };
    hub = await openHub(cdp, control, extensionId, {
      nativeScript: localSearchNativeMockScript({
        queries: {
          pagequery: { pages: [[]], total: 0 },
          Reports: { pages: [[v020Dir]], total: 1 }
        },
        actStateByNeedle: {
          "missing-folder": "not-found",
          "denied-folder": "denied",
          "unopenable-folder": "invalid-request"
        }
      })
    });
    await setSearchQuery(cdp, hub.sessionId, "C:\\Users\\demo\\reports");
    const pathRow = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const row = document.querySelector('[data-testid="local-path-row"]');
          const open = document.querySelector('[data-testid="local-path-open"]');
          const first = document.querySelector('[data-testid="band-rows-local-search"]')?.firstElementChild;
          return row && open && first === row
            ? { kind: row.getAttribute('data-path-kind'), text: open.textContent }
            : null;
        })()`,
        1
      ),
      15000,
      25
    );
    if (pathRow) {
      await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="local-path-open"]').click()`, 1);
    }
    const openedFolder = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `globalThis.__localNative.sent.find((message) => message.op === 'act' && message.action === 'open' && message.path === 'C:\\\\Users\\\\demo\\\\reports') ?? null`,
        1
      ),
      15000,
      25
    );
    await setSearchQuery(cdp, hub.sessionId, "file:///C:/Users/demo/x.html");
    const fileChoices = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const row = document.querySelector('[data-testid="local-path-row"]');
          const reveal = document.querySelector('[data-testid="local-path-reveal"]');
          const openFile = document.querySelector('[data-testid="local-path-open-file"]');
          return row?.getAttribute('data-path-kind') === 'file' && reveal && openFile
            ? { reveal: reveal.textContent, openFile: openFile.textContent }
            : null;
        })()`,
        1
      ),
      15000,
      25
    );
    check(
      "v020-c. a typed folder path opens via act open, and a file URL offers reveal plus open",
      pathRow?.kind === "directory" &&
        Boolean(openedFolder) &&
        fileChoices?.openFile === S.localSearch.openFile,
      JSON.stringify({ pathRow, openedFolder, fileChoices })
    );

    await setSearchQuery(cdp, hub.sessionId, "C:\\Users\\demo\\missing-folder");
    const missingRow = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('[data-testid="local-path-open"]')?.textContent.includes('missing-folder') ? true : null`,
        1
      ),
      15000,
      25
    );
    if (missingRow) {
      await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="local-path-open"]').click()`, 1);
    }
    const missingText = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('[data-testid="local-path-error"]')?.textContent === ${JSON.stringify(S.localSearch.pathNotFound)} ? ${JSON.stringify(S.localSearch.pathNotFound)} : null`,
        1
      ),
      15000,
      25
    );
    const missingLayout = missingText && await evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const row = document.querySelector('[data-testid="local-path-row"]');
        const error = document.querySelector('[data-testid="local-path-error"]');
        if (!row || !error) return null;
        const rowBox = row.getBoundingClientRect();
        const errorBox = error.getBoundingClientRect();
        return {
          below: errorBox.top >= rowBox.bottom - 0.5,
          leftAligned: Math.abs(errorBox.left - rowBox.left) <= 1,
          rowLeft: rowBox.left,
          errorLeft: errorBox.left,
          rowBottom: rowBox.bottom,
          errorTop: errorBox.top
        };
      })()`,
      1
    );
    await setSearchQuery(cdp, hub.sessionId, "C:\\Users\\demo\\denied-folder");
    const deniedRow = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('[data-testid="local-path-open"]')?.textContent.includes('denied-folder') ? true : null`,
        1
      ),
      15000,
      25
    );
    if (deniedRow) {
      await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="local-path-open"]').click()`, 1);
    }
    const deniedText = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('[data-testid="local-path-error"]')?.textContent === ${JSON.stringify(S.localSearch.pathDenied)} ? ${JSON.stringify(S.localSearch.pathDenied)} : null`,
        1
      ),
      15000,
      25
    );
    check(
      "v020-d. typed path not-found and denied responses render under the path row",
      missingText === S.localSearch.pathNotFound &&
        deniedText === S.localSearch.pathDenied &&
        Boolean(missingLayout?.below) &&
        Boolean(missingLayout?.leftAligned),
      JSON.stringify({ missingText, deniedText, missingLayout })
    );

    await setSearchQuery(cdp, hub.sessionId, "C:\\Users\\demo\\unopenable-folder");
    const unopenableRow = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('[data-testid="local-path-open"]')?.textContent.includes('unopenable-folder') ? true : null`,
        1
      ),
      15000,
      25
    );
    if (unopenableRow) {
      await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="local-path-open"]').click()`, 1);
    }
    const unopenableToast = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `document.querySelector('.toast')?.textContent === ${JSON.stringify(S.toast.pathUnopenable)} ? ${JSON.stringify(S.toast.pathUnopenable)} : null`,
        1
      ),
      15000,
      25
    );
    check(
      "v020-l3. invalid-request from open/reveal becomes a friendly toast, never the raw state",
      unopenableToast === S.toast.pathUnopenable,
      JSON.stringify({ unopenableToast })
    );

    await setSearchQuery(cdp, hub.sessionId, "Reports");
    const dirRowReady = await waitFor(() =>
      evalIn(cdp, hub.sessionId, `Boolean(document.querySelector('[data-testid="local-row-v020-dir-open"]'))`, 1),
      15000,
      25
    );
    if (dirRowReady) {
      await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="local-row-v020-dir-open"]').click()`, 1);
    }
    const directoryOpen = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `globalThis.__localNative.sent.find((message) => message.op === 'act' && message.action === 'open' && message.resultId === 'v020-dir-open') ?? null`,
        1
      ),
      15000,
      25
    );
    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="local-reveal-v020-dir-open"]').click()`, 1);
    const directoryReveal = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `globalThis.__localNative.sent.find((message) => message.op === 'act' && message.action === 'reveal' && message.resultId === 'v020-dir-open') ?? null`,
        1
      ),
      15000,
      25
    );
    check(
      "v020-e. a directory search row opens itself and the folder button still reveals",
      Boolean(directoryOpen) && Boolean(directoryReveal),
      JSON.stringify({ directoryOpen, directoryReveal })
    );

    const bandIconState = await evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const toggle = document.querySelector('[data-testid="band-toggle-local-search"]');
        const hint = document.querySelector('[data-testid="local-search-scope-hint"]');
        return {
          text: toggle?.textContent ?? '',
          svg: Boolean(toggle?.querySelector('svg')),
          emoji: (toggle?.textContent ?? '').includes('💽'),
          hint: hint?.getAttribute('title') ?? null
        };
      })()`,
      1
    );
    check(
      "v020-g. local band heading uses a folder SVG and no disk emoji",
      Boolean(bandIconState?.svg) && bandIconState.emoji === false,
      JSON.stringify(bandIconState)
    );
    check(
      "v020-h. local band heading exposes the scope tooltip",
      bandIconState?.hint === S.localSearch.scopeHint,
      JSON.stringify(bandIconState)
    );

    await evalIn(
      cdp,
      hub.sessionId,
      `document.querySelector('[data-testid=${JSON.stringify(`bookmark-folder-${bookmarkFixture.folderId}`)}]')?.click()`,
      1
    );
    const bookmarkFaviconState = await waitFor(() =>
      evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const link = document.querySelector('[data-testid=${JSON.stringify(`bookmark-item-link-${bookmarkFixture.linkId}`)}]');
          if (!link) return null;
          return {
            img: Boolean(link.querySelector('img.favicon, img[data-type-icon="web-favicon"]')),
            globe: Boolean(link.querySelector('[data-type-icon="web-fallback"]')),
            height: link.getBoundingClientRect().height
          };
        })()`,
        1
      ),
      15000,
      25
    );
    check(
      "v020-f. bookmark dropdown links include a favicon or globe fallback",
      Boolean(bookmarkFaviconState) &&
        (bookmarkFaviconState.img || bookmarkFaviconState.globe) &&
        bookmarkFaviconState.height === 30,
      JSON.stringify(bookmarkFaviconState)
    );
  }

  async function runV021RecentMetaTests() {
    await resetHubFixture(cdp, control.sessionId);
    const v021Now = Date.now();
    const v021OpenUrl = `https://example.com/v021-open-${v021Now}`;
    await openTab(cdp, control.sessionId, v021OpenUrl);
    const v021Open = await waitForEntry(cdp, control.sessionId, v021OpenUrl);
    const v021Today = fixtureEntry({
      id: "v021-meta-today",
      url: `https://example.com/v021-today-${v021Now}`,
      title: "V021 opened minutes ago",
      at: v021Now - 5 * 60 * 1000
    });
    v021Today.visitCount = 5;
    const v021Earlier = fixtureEntry({
      id: "v021-meta-earlier",
      url: `https://example.com/v021-earlier-${v021Now}`,
      title: "V021 opened three days ago",
      at: v021Now - 3 * 24 * 60 * 60 * 1000
    });
    v021Earlier.visitCount = 12;
    const v021Pinned = fixtureEntry({
      id: "v021-meta-pinned",
      url: "file:///C:/e2e/v021/pinned.html",
      kind: "html",
      title: "V021 pinned",
      at: v021Now - 2 * 60 * 60 * 1000
    });
    v021Pinned.pinned = true;
    v021Pinned.visitCount = 3;
    const v021Later = fixtureEntry({
      id: "v021-meta-later",
      url: `https://example.com/v021-later-${v021Now}`,
      title: "V021 parked for later",
      at: v021Now - 24 * 60 * 60 * 1000
    });
    v021Later.later = true;
    v021Later.laterAt = v021Now - 60 * 1000;
    v021Later.visitCount = 4;
    const v021Entries = [v021Today, v021Earlier, v021Pinned, v021Later];
    const v021CloseSetId = "v021cs";
    const v021CloseSetRowId = `cs${v021CloseSetId}0`;
    await evalIn(
      cdp,
      control.sessionId,
      `chrome.storage.local.set({
        ...${JSON.stringify(entryRecord(v021Entries))},
        'index:newtab': ${JSON.stringify(v021Entries)},
        'closeset:${v021CloseSetId}': {
          id: '${v021CloseSetId}',
          at: ${v021Now - 10 * 60 * 1000},
          kind: 'all',
          name: 'V021 close set',
          items: [{ url: 'https://example.com/v021-closed-${v021Now}', title: 'V021 closed together', kind: 'web', group: 'example.com' }],
          reopenedUrls: []
        }
      })`
    );
    hub = await openHub(cdp, control, extensionId);
    await leaveHubRows(cdp, hub.sessionId);
    // "Shown" means laid out and painted: rect, visibility, and opacity of the
    // element itself and, for buttons, of the .row-actions wrapper too.
    const v021ReadRow = (entryId) => `(() => {
      const row = document.querySelector('[data-entry-id=${JSON.stringify(entryId)}]');
      if (!row) return null;
      const painted = (element) => {
        if (!element) return false;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.visibility === 'visible' && Number(style.opacity) > 0;
      };
      const meta = row.querySelector('.row-meta');
      const time = meta?.querySelector('time');
      const actions = row.querySelector('.row-actions');
      const buttons = actions ? [...actions.querySelectorAll('button')] : [];
      return {
        testid: row.dataset.testid,
        label: row.getAttribute('aria-label'),
        hasMeta: Boolean(meta),
        text: meta?.textContent ?? null,
        stamp: time?.textContent ?? null,
        dateTime: time?.getAttribute('datetime') ?? null,
        metaShown: painted(meta),
        buttonCount: buttons.length,
        shownButtons: buttons.filter((button) => painted(actions) && painted(button)).map((button) => button.dataset.testid),
        hovered: row.matches(':hover'),
        focused: row.contains(document.activeElement)
      };
    })()`;
    const v021Rest = await waitFor(async () => {
      const today = await evalIn(cdp, hub.sessionId, v021ReadRow(v021Today.id), 1);
      const earlier = await evalIn(cdp, hub.sessionId, v021ReadRow(v021Earlier.id), 1);
      const pinned = await evalIn(cdp, hub.sessionId, v021ReadRow(v021Pinned.id), 1);
      const later = await evalIn(cdp, hub.sessionId, v021ReadRow(v021Later.id), 1);
      const open = v021Open ? await evalIn(cdp, hub.sessionId, v021ReadRow(v021Open.entry.id), 1) : null;
      if (!(today?.buttonCount === 3 && earlier?.buttonCount === 3 && pinned?.buttonCount === 4 && later?.buttonCount === 3 && open?.buttonCount === 3)) return null;
      const expanded = await evalIn(
        cdp,
        hub.sessionId,
        `(() => {
          const block = document.querySelector('[data-close-set-id=${JSON.stringify(v021CloseSetId)}]');
          if (!block) return false;
          if (block.dataset.expanded !== 'true') document.querySelector('[data-testid="closeset-toggle-${v021CloseSetId}"]')?.click();
          return true;
        })()`,
        1
      );
      if (!expanded) return null;
      const closeSetRow = await evalIn(cdp, hub.sessionId, v021ReadRow(v021CloseSetRowId), 1);
      return closeSetRow ? { today, earlier, pinned, later, open, closeSetRow, readAt: Date.now() } : null;
    });
    // Independent oracle: the stamp rule written out again here rather than
    // imported from strings.ts, evaluated at both ends of the window in which
    // the hub could have rendered, so a midnight in between cannot fail the run.
    const v021Pad = (part) => String(part).padStart(2, "0");
    const v021Oracle = (entry, nowMs) => {
      const at = new Date(entry.lastSeenAt);
      const now = new Date(nowMs);
      const dayOf = (date) => [date.getFullYear(), date.getMonth(), date.getDate()].join("-");
      const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      const clock = `${v021Pad(at.getHours())}:${v021Pad(at.getMinutes())}`;
      const calendar = `${at.getFullYear() === now.getFullYear() ? "" : `${at.getFullYear()}/`}${at.getMonth() + 1}/${at.getDate()} ${clock}`;
      const stamp = dayOf(at) === dayOf(now) ? S.rowMeta.today(clock) : dayOf(at) === dayOf(yesterday) ? S.rowMeta.yesterday(clock) : calendar;
      const visits = S.rowMeta.visits(entry.visitCount);
      return {
        stamp,
        text: `${stamp}·${visits}`,
        dateTime: at.toISOString(),
        label: `${S.action.openNew}: ${entry.title}${S.rowMeta.label(stamp, visits)}`
      };
    };
    const v021RestMatches = (state, entry) => {
      if (!state || state.testid !== `row-recent-${entry.id}` || !state.metaShown || state.hovered || state.focused) return false;
      return [v021Now, v021Rest.readAt].some((nowMs) => {
        const expected = v021Oracle(entry, nowMs);
        return state.stamp === expected.stamp && state.text === expected.text && state.dateTime === expected.dateTime && state.label === expected.label;
      });
    };
    check(
      "v021-a. recent rows show the last-open stamp and visit count at rest; open, later, and close-set rows do not",
      Boolean(v021Rest)
        && v021RestMatches(v021Rest.today, v021Today)
        && v021RestMatches(v021Rest.earlier, v021Earlier)
        && v021RestMatches(v021Rest.pinned, v021Pinned)
        && /^(\d{4}\/)?\d{1,2}\/\d{1,2} \d{2}:\d{2}$/.test(v021Rest.earlier.stamp)
        && JSON.stringify(v021Rest.today.shownButtons) === "[]"
        && JSON.stringify(v021Rest.pinned.shownButtons) === JSON.stringify([`pin-${v021Pinned.id}`])
        && v021Rest.open.testid === `row-open-${v021Open.entry.id}` && v021Rest.open.hasMeta === false
        && v021Rest.later.testid === `row-later-${v021Later.id}` && v021Rest.later.hasMeta === false
        && v021Rest.closeSetRow.testid === `row-recent-${v021CloseSetRowId}` && v021Rest.closeSetRow.hasMeta === false,
      JSON.stringify({
        rest: v021Rest,
        expected: v021Rest ? Object.fromEntries([v021Today, v021Earlier, v021Pinned].map((entry) => [entry.id, v021Oracle(entry, v021Rest.readAt)])) : null
      })
    );

    const v021Hovered = await hoverEntry(cdp, hub.sessionId, v021Today.id);
    const v021Hover = v021Hovered && await waitFor(() =>
      evalIn(cdp, hub.sessionId, v021ReadRow(v021Today.id), 1).then((state) => (
        state?.hovered && state.hasMeta && !state.metaShown && state.shownButtons.length === state.buttonCount ? state : null
      )),
      15000,
      25
    );
    await leaveHubRows(cdp, hub.sessionId);
    const v021Left = await waitFor(() =>
      evalIn(cdp, hub.sessionId, v021ReadRow(v021Today.id), 1).then((state) => (
        state && !state.hovered && state.metaShown && state.shownButtons.length === 0 ? state : null
      )),
      15000,
      25
    );
    check(
      "v021-b. hovering a recent row swaps the stamp for its painted action buttons, and leaving restores the stamp",
      Boolean(v021Hover)
        && JSON.stringify(v021Hover.shownButtons) === JSON.stringify([`later-${v021Today.id}`, `pin-${v021Today.id}`, `remove-${v021Today.id}`])
        && Boolean(v021Left),
      JSON.stringify({ hover: v021Hover, left: v021Left })
    );

    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-entry-id=${JSON.stringify(v021Pinned.id)}]')?.focus()`, 1);
    const v021Focus = await waitFor(() =>
      evalIn(cdp, hub.sessionId, v021ReadRow(v021Pinned.id), 1).then((state) => (
        state?.focused && !state.hovered && !state.metaShown && state.shownButtons.length === state.buttonCount ? state : null
      )),
      15000,
      25
    );
    await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="hub-search"]')?.focus()`, 1);
    const v021Blur = await waitFor(() =>
      evalIn(cdp, hub.sessionId, v021ReadRow(v021Pinned.id), 1).then((state) => (
        state && !state.focused && state.metaShown && JSON.stringify(state.shownButtons) === JSON.stringify([`pin-${v021Pinned.id}`]) ? state : null
      )),
      15000,
      25
    );
    check(
      "v021-c. keyboard focus swaps the stamp the same way; a pinned row keeps its painted pin button beside the stamp at rest",
      Boolean(v021Focus)
        && JSON.stringify(v021Focus.shownButtons) === JSON.stringify([`later-${v021Pinned.id}`, `pin-${v021Pinned.id}`, `reveal-${v021Pinned.id}`, `remove-${v021Pinned.id}`])
        && Boolean(v021Blur),
      JSON.stringify({ focus: v021Focus, blur: v021Blur })
    );
  }

  async function runV016ToolbarTests() {
  await resetHubFixture(cdp, control.sessionId);
  hub = await openHub(cdp, control, extensionId);
  const v016ToolbarState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const actions = document.querySelector('.tabstrip-actions');
        const buttons = [...(actions?.querySelectorAll(':scope > button') ?? [])];
        const close = document.querySelector('[data-testid="tabstrip-close-duplicates"]');
        if (!actions || buttons.length !== 4 || !close?.disabled) return null;
        return {
          order: [...actions.children].map((child) => child.dataset.testid || (child.classList.contains('tabstrip-scope') ? '.tabstrip-scope' : child.tagName)),
          buttons: buttons.map((button) => ({
            text: button.textContent.trim(),
            title: button.title.trim(),
            ariaLabel: (button.getAttribute('aria-label') ?? '').trim(),
            svgCount: button.querySelectorAll(':scope > svg').length
          })),
          futureSlot: Boolean(document.querySelector('.tabstrip-future-slot')),
          closeDisabled: close.disabled
        };
      })()`,
      1
    )
  );
  check(
    "v016-a. tab-strip controls keep collapse, expand, close-duplicates, close-all, scope DOM order",
    stableStringify(v016ToolbarState?.order) === stableStringify([
      "tabstrip-collapse",
      "tabstrip-expand",
      "tabstrip-close-duplicates",
      "tabstrip-close-all",
      ".tabstrip-scope"
    ]),
    JSON.stringify(v016ToolbarState)
  );
  check(
    "v016-b. tab-strip action buttons are icon-only with accessible names",
    v016ToolbarState?.buttons.every((button) =>
      button.text === "" && button.title.length > 0 && button.ariaLabel.length > 0 && button.svgCount === 1
    ),
    JSON.stringify(v016ToolbarState?.buttons)
  );
  check("v016-c. obsolete future slot is absent", v016ToolbarState?.futureSlot === false, JSON.stringify(v016ToolbarState));
  check("v016-f. close-duplicates is disabled with zero candidates", v016ToolbarState?.closeDisabled === true, JSON.stringify(v016ToolbarState));

  await resetHubFixture(cdp, control.sessionId);
  const v016DuplicateAt = Date.now();
  const v016DuplicateUrl = `${tabFixtureOrigin}/v016-duplicate-${v016DuplicateAt}.html`;
  const v016PinnedDuplicateUrl = `${tabFixtureOrigin}/v016-pinned-duplicate-${v016DuplicateAt}.html`;
  const v016OlderTab = await openTab(cdp, control.sessionId, v016DuplicateUrl);
  const v016NewerTab = await openTab(cdp, control.sessionId, v016DuplicateUrl);
  const v016PinnedTab = await openTab(cdp, control.sessionId, v016PinnedDuplicateUrl);
  const v016PinnedPeer = await openTab(cdp, control.sessionId, v016PinnedDuplicateUrl);
  await evalIn(cdp, control.sessionId, `chrome.tabs.update(${v016PinnedTab}, { pinned: true })`, 1);
  const v016DuplicateTabs = [v016OlderTab, v016NewerTab, v016PinnedTab, v016PinnedPeer];
  const v016TabsLoaded = await waitFor(() => evalIn(
    cdp,
    control.sessionId,
    `Promise.all(${JSON.stringify(v016DuplicateTabs)}.map((id) => chrome.tabs.get(id)))
      .then((tabs) => tabs.every((tab) => tab.status === "complete" && !tab.pendingUrl))`,
    1
  ));
  hub = await openHub(cdp, control, extensionId);
  await setTabstripScope(cdp, hub.sessionId, "all");
  const v016HubTabId = await evalIn(cdp, hub.sessionId, "chrome.tabs.getCurrent().then((tab) => tab.id)", 1);
  await evalIn(cdp, control.sessionId, `chrome.tabs.update(${v016OlderTab}, { active: true })`, 1);
  await sleep(80);
  await evalIn(cdp, control.sessionId, `chrome.tabs.update(${v016NewerTab}, { active: true })`, 1);
  await sleep(80);
  await evalIn(cdp, control.sessionId, `chrome.tabs.update(${v016HubTabId}, { active: true })`, 1);
  const v016AccessOrder = await evalIn(
    cdp,
    control.sessionId,
    `Promise.all([${v016OlderTab}, ${v016NewerTab}].map((id) => chrome.tabs.get(id))).then((tabs) => tabs.map((tab) => ({ id: tab.id, lastAccessed: tab.lastAccessed })))`,
    1
  );
  const v016ExpectedKeep = [...v016AccessOrder].sort(
    (left, right) => (right.lastAccessed ?? Number.NEGATIVE_INFINITY) - (left.lastAccessed ?? Number.NEGATIVE_INFINITY) || left.id - right.id
  )[0].id;
  const v016CloseReady = await waitFor(() =>
    evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="tabstrip-close-duplicates"]')?.disabled === false`, 1)
  );
  await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="tabstrip-close-duplicates"]')?.click()`, 1);
  const v016DuplicateClosed = await waitFor(() =>
    evalIn(
      cdp,
      control.sessionId,
      `(async () => {
        const ids = ${JSON.stringify([v016OlderTab, v016NewerTab])};
        const present = [];
        for (const id of ids) {
          if (await chrome.tabs.get(id).then(() => true).catch(() => false)) present.push(id);
        }
        const pinned = await chrome.tabs.get(${v016PinnedTab}).then((tab) => tab.pinned).catch(() => false);
        const pinnedPeerGone = await chrome.tabs.get(${v016PinnedPeer}).then(() => false).catch(() => true);
        const hubPresent = await chrome.tabs.get(${v016HubTabId}).then(() => true).catch(() => false);
        const undo = (await chrome.storage.local.get('undo:lastClosed'))['undo:lastClosed'];
        return present.length === 1 && pinned && pinnedPeerGone && hubPresent && undo?.label === 'かぶり閉じる'
          ? { present, pinned, pinnedPeerGone, hubPresent, undo }
          : null;
      })()`,
      1
    )
  );
  check(
    "v016-d. close-duplicates keeps the most recent tab and preserves the hub and pinned tabs",
    Boolean(v016TabsLoaded && v016CloseReady) &&
      stableStringify(v016DuplicateClosed?.present) === stableStringify([v016ExpectedKeep]) &&
      v016DuplicateClosed?.pinned && v016DuplicateClosed.pinnedPeerGone && v016DuplicateClosed.hubPresent &&
      v016DuplicateClosed.undo?.urls?.length === 2,
    `loaded=${Boolean(v016TabsLoaded)} access=${JSON.stringify(v016AccessOrder)} expectedKeep=${v016ExpectedKeep} result=${JSON.stringify(v016DuplicateClosed)}`
  );

  await resetHubFixture(cdp, control.sessionId);
  const v016ScopeAt = Date.now();
  const v016ScopedPdfUrl = `${tabFixtureOrigin}/v016-scope-${v016ScopeAt}.pdf`;
  const v016HtmlTabs = [
    await openTab(cdp, control.sessionId, FILE_HTML),
    await openTab(cdp, control.sessionId, FILE_HTML)
  ];
  const v016PdfTabs = [
    await openTab(cdp, control.sessionId, v016ScopedPdfUrl),
    await openTab(cdp, control.sessionId, v016ScopedPdfUrl)
  ];
  hub = await openHub(cdp, control, extensionId);
  await setTabstripScope(cdp, hub.sessionId, "pdf");
  const v016ScopeHubTabId = await evalIn(cdp, hub.sessionId, "chrome.tabs.getCurrent().then((tab) => tab.id)", 1);
  await evalIn(cdp, control.sessionId, `chrome.tabs.update(${v016PdfTabs[0]}, { active: true })`, 1);
  await sleep(80);
  await evalIn(cdp, control.sessionId, `chrome.tabs.update(${v016PdfTabs[1]}, { active: true })`, 1);
  await sleep(80);
  await evalIn(cdp, control.sessionId, `chrome.tabs.update(${v016ScopeHubTabId}, { active: true })`, 1);
  const v016PdfAccessOrder = await evalIn(
    cdp,
    control.sessionId,
    `Promise.all(${JSON.stringify(v016PdfTabs)}.map((id) => chrome.tabs.get(id))).then((tabs) => tabs.map((tab) => ({ id: tab.id, lastAccessed: tab.lastAccessed })))`,
    1
  );
  const v016ExpectedPdfKeep = [...v016PdfAccessOrder].sort(
    (left, right) => (right.lastAccessed ?? Number.NEGATIVE_INFINITY) - (left.lastAccessed ?? Number.NEGATIVE_INFINITY) || left.id - right.id
  )[0].id;
  const v016PdfReady = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `document.querySelector('[data-testid="tabstrip-scope"]')?.value === 'pdf' && document.querySelector('[data-testid="tabstrip-close-duplicates"]')?.disabled === false`,
      1
    )
  );
  await evalIn(cdp, hub.sessionId, `document.querySelector('[data-testid="tabstrip-close-duplicates"]')?.click()`, 1);
  const v016ScopedClose = await waitFor(() =>
    evalIn(
      cdp,
      control.sessionId,
      `(async () => {
        const pdf = [];
        for (const id of ${JSON.stringify(v016PdfTabs)}) {
          if (await chrome.tabs.get(id).then(() => true).catch(() => false)) pdf.push(id);
        }
        const html = [];
        for (const id of ${JSON.stringify(v016HtmlTabs)}) {
          if (await chrome.tabs.get(id).then(() => true).catch(() => false)) html.push(id);
        }
        return pdf.length === 1 ? { pdf, html } : null;
      })()`,
      1
    )
  );
  const v016ExpectedToast = S.tabstrip.closedDuplicatesToast(S.kind.pdf, 1);
  const v016PostCloseUi = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const close = document.querySelector('[data-testid="tabstrip-close-duplicates"]');
        const toast = document.querySelector('.toast > span')?.textContent;
        return close?.disabled && toast ? { disabled: close.disabled, toast } : null;
      })()`,
      1
    )
  );
  check(
    "v016-e. PDF scope closes only the PDF duplicate",
    Boolean(v016PdfReady) &&
      stableStringify(v016ScopedClose?.pdf) === stableStringify([v016ExpectedPdfKeep]) &&
      stableStringify(v016ScopedClose?.html) === stableStringify(v016HtmlTabs),
    `access=${JSON.stringify(v016PdfAccessOrder)} expectedKeep=${v016ExpectedPdfKeep} result=${JSON.stringify(v016ScopedClose)}`
  );
  check(
    "v016-f. close-duplicates disables after the scoped candidates are gone",
    v016PostCloseUi?.disabled === true,
    JSON.stringify(v016PostCloseUi)
  );
  const v016AllowedToasts = [v016ExpectedToast];
  for (let n = 1; n <= 9; n += 1) v016AllowedToasts.push(`${v016ExpectedToast} / ${S.tabstrip.closedBlankHubs(n)}`);
  check(
    "v016-g. duplicate-close toast uses the scoped success wording",
    v016AllowedToasts.includes(v016PostCloseUi?.toast),
    `expected=${JSON.stringify(v016ExpectedToast)} actual=${JSON.stringify(v016PostCloseUi?.toast)}`
  );
  }

  await resetHubFixture(cdp, control.sessionId);
  const densityAt = Date.now();
  const densityEntries = Array.from({ length: 140 }, (_, index) =>
    fixtureEntry({
      id: `q-density-${String(index).padStart(3, "0")}`,
      url: `file:///C:/e2e/density/group-${String(Math.floor(index / 7)).padStart(2, "0")}/item-${index}.html`,
      kind: "html",
      service: "other",
      group: `density-group-${String(Math.floor(index / 7)).padStart(2, "0")}`,
      title: `density item ${index}`,
      at: densityAt - index
    })
  );
  await evalIn(
    cdp,
    control.sessionId,
    `chrome.storage.local.set({
      ...${JSON.stringify(entryRecord(densityEntries))},
      'index:newtab': ${JSON.stringify(densityEntries)},
      [${JSON.stringify(HUB_INDEX_SETTINGS_KEY)}]: { sourceUrl: ${JSON.stringify(HUB_INDEX_PERF_URL)} }
    })`
  );
  hub = await openHub(cdp, control, extensionId, { initScript: hubIndexSpyScript([HUB_INDEX_PERF_URL]) });
  await cdp.send(
    "Emulation.setDeviceMetricsOverride",
    { width: 1680, height: 1000, deviceScaleFactor: 1, mobile: false },
    hub.sessionId
  );
  const densityState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const fixtureIds = new Set(${JSON.stringify(densityEntries.map((entry) => entry.id))});
        const rows = [...document.querySelectorAll('[data-entry-id]')].filter((row) => fixtureIds.has(row.dataset.entryId));
        if (rows.length !== 140) return null;
        const within = rows.filter((row) => {
          const rect = row.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth;
        }).length;
        return { innerWidth, innerHeight, total: rows.length, within, groups: document.querySelectorAll('[data-testid="band-recent"] .hub-group').length, renderMs: performance.now() };
      })()`,
      1
    )
  );
  check(
    "q. dense layout and initial render timing stay within the v0.13 baseline",
    densityState?.innerWidth === 1680 &&
      densityState?.innerHeight === 1000 &&
      densityState.within >= 100 &&
      densityState.groups === 20 &&
      densityState.renderMs < V013_DENSE_RENDER_BASELINE_MS * 1.1,
    `${JSON.stringify(densityState)} baselineMs=${V013_DENSE_RENDER_BASELINE_MS} limitMs=${(V013_DENSE_RENDER_BASELINE_MS * 1.1).toFixed(1)}`
  );

  const perfInitialFetches = await waitFor(() => evalIn(cdp, hub.sessionId, `(
    document.querySelector('[data-testid="band-count-hub-index"]')?.textContent === '4000'
      ? globalThis.__hubIndexFetches.length : null
  )`, 1));
  await setSearchQuery(cdp, hub.sessionId, "perfcommon");
  const hubIndexPerfState = await waitFor(() =>
    evalIn(
      cdp,
      hub.sessionId,
      `(() => {
        const band = document.querySelector('[data-testid="band-hub-index"]');
        const rows = band?.querySelectorAll('[data-hub-index-id]').length;
        const total = Number(document.querySelector('[data-testid="band-count-hub-index"]')?.textContent);
        const more = document.querySelector('[data-testid="hub-index-show-more"]')?.textContent;
        const fetches = globalThis.__hubIndexFetches.length;
        return rows === 100 && total === 4000 ? { rows, total, more, fetches } : null;
      })()`,
      1
    ),
    30000
  );
  check(
    "q2. browsing and searching 4000 hub rows use one read and show 100 rows",
    perfInitialFetches === 1 &&
      hubIndexPerfState?.rows === 100 &&
      hubIndexPerfState.total === 4000 &&
      hubIndexPerfState.more === S.hubIndex.showMore(3900) &&
      hubIndexPerfState.fetches === 1 &&
      densityState?.renderMs < V014_HUB_INDEX_RENDER_BASELINE_MS * 1.1,
    `render=${densityState?.renderMs} baselineMs=${V014_HUB_INDEX_RENDER_BASELINE_MS} limitMs=${(V014_HUB_INDEX_RENDER_BASELINE_MS * 1.1).toFixed(1)} initialFetches=${perfInitialFetches} search=${JSON.stringify(hubIndexPerfState)}`
  );

  await runV016ToolbarTests();
  await runV018LocalSearchTests();
  await runV019CloseAllTests();
  await runV020HoverPathFaviconTests();
  await runV021RecentMetaTests();

  const singleVisitUrl = pathToFileURL(SINGLE_VISIT_PATH).href;
  const singleVisitTab = await openTab(cdp, control.sessionId, singleVisitUrl);
  const singleVisit = await waitForEntry(cdp, control.sessionId, singleVisitUrl, (entry) => entry.visitCount === 1);
  await evalIn(cdp, control.sessionId, `chrome.tabs.remove(${singleVisitTab})`);
  const singleVisitSelector = `[data-testid="row-recent-${singleVisit?.entry.id}"] .row-meta`;
  const singleVisitRecent = await waitFor(() => evalIn(cdp, hub.sessionId,
    `document.querySelector(${JSON.stringify(singleVisitSelector)})?.textContent ?? null`, 1));
  check("one HTML visit appears in Recent after closing the tab",
    singleVisit?.entry.kind === "html" && singleVisitRecent?.includes(S.rowMeta.visits(1)),
    String(singleVisitRecent));

  if (openedBookmarkTabs?.length) {
    await evalIn(cdp, control.sessionId, `chrome.tabs.remove(${JSON.stringify(openedBookmarkTabs)}).catch(() => undefined)`);
  }

  console.log(JSON.stringify({ ok: results.every((result) => result.ok), extensionId, results }, null, 2));
} catch (error) {
  console.error(error);
  check("unhandled E2E error", false, String(error));
} finally {
  await stopProcessTree(chrome);
  tabFixtureServer.closeAllConnections();
  if (tabFixtureServer.listening) await new Promise((resolve) => tabFixtureServer.close(resolve));
}

process.exit(results.every((result) => result.ok) ? 0 : 1);
