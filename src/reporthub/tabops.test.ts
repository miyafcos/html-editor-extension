const { default: assert } = await import("node:" + "assert/strict");
const { default: test } = await import("node:" + "test");
const { register } = await import("node:" + "module");

await register(
  `data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, nextResolve) {
      try {
        return await nextResolve(specifier, context);
      } catch (error) {
        const bare = specifier.split("?")[0];
        if ((specifier.startsWith(".") || specifier.startsWith("/")) && !/\\.[a-zA-Z0-9]+$/.test(bare)) {
          return await nextResolve(specifier + ".ts", context);
        }
        throw error;
      }
    }
  `)}`,
  import.meta.url
);

const types: typeof import("./types") = await import(new URL("./types.ts", import.meta.url).href);
const urlMod: typeof import("./url") = await import(new URL("./url.ts", import.meta.url).href);
const { DEFAULT_SETTINGS } = types;
const { normalizeFileUrl } = urlMod;

type TabLike = {
  id: number;
  url: string;
  pendingUrl?: string;
  active: boolean;
  pinned: boolean;
  audible?: boolean;
  windowId: number;
  groupId: number;
  lastAccessed?: number;
  title?: string;
  favIconUrl?: string;
};

type ChromeMockOptions = {
  tabs: TabLike[];
  sendMessage?: (tabId: number) => Promise<unknown>;
  failCloseSetWrite?: boolean;
};

type ChromeMock = {
  removed: number[];
  created: string[];
  localStore: Record<string, unknown>;
  sessionStore: Record<string, unknown>;
  tabs: TabLike[];
};

function installChrome(options: ChromeMockOptions): ChromeMock {
  const state: ChromeMock = {
    removed: [],
    created: [],
    localStore: {},
    sessionStore: {},
    tabs: options.tabs
  };

  const getStore = (store: Record<string, unknown>, key: unknown): Record<string, unknown> => {
    if (key == null) return { ...store };
    if (typeof key === "string") return { [key]: store[key] };
    if (Array.isArray(key)) return Object.fromEntries(key.map((item) => [item, store[item as string]]));
    const defaults = key as Record<string, unknown>;
    return Object.fromEntries(Object.keys(defaults).map((item) => [item, store[item] ?? defaults[item]]));
  };

  const chromeMock = {
    runtime: {
      getURL: (path: string) => `chrome-extension://testid/${path}`
    },
    tabs: {
      query: async (info: { windowId?: number; url?: string; active?: boolean } = {}) => {
        return state.tabs.filter((tab) => {
          if (info.windowId != null && tab.windowId !== info.windowId) return false;
          if (info.active != null && tab.active !== info.active) return false;
          if (typeof info.url === "string" && info.url === "file:///*") return tab.url.startsWith("file:");
          return true;
        });
      },
      sendMessage: async (tabId: number, _message: unknown) => {
        if (options.sendMessage) return options.sendMessage(tabId);
        throw new Error("Receiving end does not exist");
      },
      remove: async (ids: number | number[]) => {
        const list = Array.isArray(ids) ? ids : [ids];
        state.removed.push(...list);
        state.tabs = state.tabs.filter((tab) => !list.includes(tab.id));
      },
      create: async ({ url }: { url: string }) => {
        state.created.push(url);
        const id = 1000 + state.created.length;
        const tab: TabLike = {
          id,
          url,
          active: false,
          pinned: false,
          windowId: 1,
          groupId: -1,
          title: url
        };
        state.tabs.push(tab);
        return tab;
      },
      group: async () => 1,
      get: async (id: number) => {
        const tab = state.tabs.find((item) => item.id === id);
        if (!tab) throw new Error("No tab");
        return tab;
      }
    },
    tabGroups: {
      query: async () => [],
      update: async () => ({})
    },
    storage: {
      local: {
        get: async (key: unknown) => getStore(state.localStore, key),
        set: async (items: Record<string, unknown>) => {
          if (options.failCloseSetWrite && Object.keys(items).some((key) => key.startsWith("closeset:"))) {
            throw new Error("quota");
          }
          Object.assign(state.localStore, items);
        },
        remove: async (keys: string | string[]) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete state.localStore[key];
        }
      },
      session: {
        get: async (key: unknown) => getStore(state.sessionStore, key),
        set: async (items: Record<string, unknown>) => {
          Object.assign(state.sessionStore, items);
        },
        remove: async (keys: string | string[]) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete state.sessionStore[key];
        }
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      get: async () => ({ id: 1, state: "normal" }),
      update: async () => ({})
    }
  };

  (globalThis as { chrome?: unknown }).chrome = chromeMock;
  return state;
}

function hubTab(overrides: Partial<TabLike> = {}): TabLike {
  return {
    id: 1,
    url: "chrome-extension://testid/src/newtab/index.html",
    active: true,
    pinned: false,
    windowId: 1,
    groupId: -1,
    title: "hub",
    ...overrides
  };
}

function webTab(id: number, url: string, overrides: Partial<TabLike> = {}): TabLike {
  return {
    id,
    url,
    active: false,
    pinned: false,
    windowId: 1,
    groupId: -1,
    title: url,
    lastAccessed: id,
    ...overrides
  };
}

installChrome({ tabs: [hubTab()] });
const tabops: typeof import("./tabops") = await import(new URL("./tabops.ts", import.meta.url).href);
const {
  closeAllHubTabs,
  probeEditingState,
  QUICK_EDIT_TIMEOUT_MS,
  tabSetUrlsToOpen
} = tabops;

test("probeEditingState treats a hung status probe as unknown after the timeout (M-3)", async () => {
  installChrome({
    tabs: [hubTab()],
    sendMessage: () => new Promise(() => { /* never settles */ })
  });
  const started = Date.now();
  const state = await probeEditingState(7);
  const elapsed = Date.now() - started;
  assert.equal(state, "unknown");
  assert.ok(elapsed >= QUICK_EDIT_TIMEOUT_MS, `elapsed ${elapsed}`);
  assert.ok(elapsed < QUICK_EDIT_TIMEOUT_MS + 1500, `elapsed ${elapsed}`);
});

test("probeEditingState keeps no for an explicit false reply and yes for true", async () => {
  installChrome({
    tabs: [hubTab()],
    sendMessage: async (tabId) => ({ editing: tabId === 2 })
  });
  assert.equal(await probeEditingState(1), "no");
  assert.equal(await probeEditingState(2), "yes");
});

test("close-all skips a tab whose editing probe times out (M-3)", async () => {
  const mock = installChrome({
    tabs: [hubTab(), webTab(20, "https://example.com/edit-me")],
    sendMessage: () => new Promise(() => { /* never settles */ })
  });
  const result = await closeAllHubTabs(DEFAULT_SETTINGS, 1, 1, "all");
  assert.equal(result.changed, 0);
  assert.ok(result.skipped.some((item) => item.reason === "editing-unknown"));
  assert.deepEqual(mock.removed, []);
});

test("close-all aborts without closing when the close set cannot be saved (M-6)", async () => {
  const mock = installChrome({
    tabs: [hubTab(), webTab(20, "https://example.com/close-me")],
    failCloseSetWrite: true
  });
  const result = await closeAllHubTabs(DEFAULT_SETTINGS, 1, 1, "all");
  assert.equal(result.changed, 0);
  assert.deepEqual(result.failed.filter((item) => item.reason === "closeset-persist-failed"), [
    { tabId: -1, reason: "closeset-persist-failed" }
  ]);
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.tabs.some((tab) => tab.id === 20), true);
  assert.equal(Object.keys(mock.localStore).some((key) => key.startsWith("closeset:")), false);
});

test("tabSetUrlsToOpen keeps every http(s) and file URL in a mixed set (M-5)", () => {
  const already = "file:///C:/r/already.html";
  const alreadyKey = normalizeFileUrl(already)?.key;
  assert.equal(typeof alreadyKey, "string");
  const opened = tabSetUrlsToOpen(
    [
      "https://example.com/a",
      "file:///C:/r/a.html",
      "http://example.com/b",
      "chrome://settings/",
      already,
      "blob:https://example.com/id"
    ],
    new Set([alreadyKey as string])
  );
  assert.deepEqual(opened, [
    "https://example.com/a",
    "file:///C:/r/a.html",
    "http://example.com/b"
  ]);
});
