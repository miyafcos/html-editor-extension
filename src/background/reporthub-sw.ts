/**
 * Report Hub service-worker module: catalogs file:// HTML report visits and
 * serves tab-organization commands. Registered from service-worker.ts via
 * initReportHub(). Keeps its message router strictly scoped to RH_TYPES so it
 * never races the editor's own onMessage responses.
 */
import type { Msg, MsgResponse } from "../reporthub/messages";
import type { HubKind, OperationResult } from "../reporthub/tabpolicy";
import {
  enforceEntryCap,
  ensureSchemaV3,
  getMeta,
  getServiceRules,
  getSettings,
  patchEntryByKey,
  patchMeta,
  upsertVisit
} from "../reporthub/repo";
import {
  collapseHubTabs,
  closeAllHubTabs,
  closeBlankHubTabs,
  closeDuplicateHubTabs,
  closeDuplicateTabs,
  closeReportTabs,
  discardIdleReportTabs,
  discardKey,
  discardReportTabs,
  expandHubTabs,
  listReportTabs,
  openEntries,
  openTabSet,
  organizeTabs,
  saveCurrentTabSet,
  toggleCollapse,
  undoLastClose
} from "../reporthub/tabops";
import { inferService, isTargetFile, normalizeFileUrl, normalizeTarget } from "../reporthub/url";

type HubTabstripMsg = {
  type: "collapse-hub-tabs" | "expand-hub-tabs";
  windowId: number;
  hubTabId: number;
  kindScope: HubKind | "all";
};
type ReportHubMsg = Msg | HubTabstripMsg;

const RH_TYPES = new Set<ReportHubMsg["type"]>([
  "organize-tabs",
  "toggle-collapse",
  "close-duplicate-tabs",
  "close-report-tabs",
  "discard-report-tabs",
  "undo-close",
  "open-hub-dashboard",
  "open-entries",
  "save-tabset",
  "open-tabset",
  "run-backfill",
  "collapse-hub-tabs",
  "expand-hub-tabs",
  "close-duplicate-hub-tabs",
  "close-all-hub-tabs",
  "close-blank-hub-tabs"
]);

const visitKey = (tabId: number) => `tabvisit:${tabId}`;
const reloadKey = (tabId: number) => `reload:${tabId}`;
/** Set by onErrorOccurred; the error page still fires onUpdated(complete) with the
 *  original file URL, which must not be recorded as a successful visit. */
const failKey = (tabId: number) => `navfail:${tabId}`;
const AUTO_DISCARD_ALARM = "reporthub:auto-discard";
const AUTO_DISCARD_PERIOD_MINUTES = 5;
const replacementMigrations = new Map<number, Promise<void>>();
const updateTimers = new Map<number, ReturnType<typeof setTimeout>>();
const lastSignatures = new Map<number, { signature: string; at: number }>();
const tabstripOperations = new Map<number, Promise<unknown>>();
const UPDATE_DEBOUNCE_MS = 400;
let schemaReady: Promise<void> = Promise.resolve();

function queueTabstripOperation<T>(windowId: number, operation: () => Promise<T>): Promise<T> {
  const previous = tabstripOperations.get(windowId) ?? Promise.resolve();
  const queued = previous.catch(() => undefined).then(operation);
  const tracked = queued.finally(() => {
    if (tabstripOperations.get(windowId) === tracked) tabstripOperations.delete(windowId);
  });
  tabstripOperations.set(windowId, tracked);
  return queued;
}

function isHubKindScope(value: unknown): value is HubKind | "all" {
  return value === "all" || value === "web" || value === "html" || value === "pdf";
}

async function ensureAutoDiscardAlarm(): Promise<void> {
  const existing = await chrome.alarms.get(AUTO_DISCARD_ALARM);
  if (existing?.periodInMinutes === AUTO_DISCARD_PERIOD_MINUTES) return;
  await chrome.alarms.create(AUTO_DISCARD_ALARM, {
    periodInMinutes: AUTO_DISCARD_PERIOD_MINUTES
  });
}

async function migrateTabSessionKeys(addedTabId: number, removedTabId: number): Promise<void> {
  const oldKeys = [
    visitKey(removedTabId),
    reloadKey(removedTabId),
    failKey(removedTabId),
    discardKey(removedTabId)
  ];
  const newKeys = [
    visitKey(addedTabId),
    reloadKey(addedTabId),
    failKey(addedTabId),
    discardKey(addedTabId)
  ];
  const stored = await chrome.storage.session.get(oldKeys);
  const moved: Record<string, unknown> = {};
  oldKeys.forEach((key, index) => {
    if (Object.prototype.hasOwnProperty.call(stored, key)) moved[newKeys[index]] = stored[key];
  });
  if (Object.keys(moved).length) await chrome.storage.session.set(moved);
  await chrome.storage.session.remove(oldKeys);
}

export function initReportHub(): void {
  schemaReady = ensureSchemaV3();
  void chrome.action.setBadgeBackgroundColor({ color: "#2563eb" });
  void updateBadge();
  void ensureAutoDiscardAlarm();

  // Backfill once; the null check (not reason==="install") also covers the case
  // where Report Hub arrives via an *update* to the existing HTML Editor install.
  chrome.runtime.onInstalled.addListener(() => {
    void (async () => {
      await schemaReady;
      await ensureAutoDiscardAlarm();
      const meta = await getMeta();
      if (meta.backfillDoneAt == null) {
        await backfillFromHistory();
        await patchMeta({ backfillDoneAt: Date.now() });
      }
    })();
  });

  chrome.commands.onCommand.addListener((command) => {
    void (async () => {
      await schemaReady;
      const settings = await getSettings();
      if (command === "organize-collapse") await organizeTabs(settings, true);
      else if (command === "toggle-collapse") await toggleCollapse(settings);
    })();
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === "complete") scheduleTabUpdated(tabId);
    if (changeInfo.status === "complete" || changeInfo.url || changeInfo.pinned != null) {
      scheduleBadgeUpdate();
    }
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    const timer = updateTimers.get(tabId);
    if (timer) clearTimeout(timer);
    updateTimers.delete(tabId);
    lastSignatures.delete(tabId);
    void chrome.storage.session.remove([
      visitKey(tabId),
      reloadKey(tabId),
      failKey(tabId),
      discardKey(tabId)
    ]);
    void updateBadge();
  });

  chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
    const timer = updateTimers.get(removedTabId);
    if (timer) clearTimeout(timer);
    updateTimers.delete(removedTabId);
    lastSignatures.delete(removedTabId);
    const migration = migrateTabSessionKeys(addedTabId, removedTabId).finally(() => {
      if (replacementMigrations.get(addedTabId) === migration) {
        replacementMigrations.delete(addedTabId);
      }
    });
    replacementMigrations.set(addedTabId, migration);
    void migration;
    void updateBadge();
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== AUTO_DISCARD_ALARM) return;
    void (async () => {
      const settings = await getSettings();
      if (settings.autoDiscardMinutes > 0) await discardIdleReportTabs(settings);
    })();
  });

  chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId !== 0) return;
    if (!/^(?:file|https?):/.test(details.url)) return;
    if (details.transitionType === "reload") {
      void chrome.storage.session.set({ [reloadKey(details.tabId)]: true });
    }
  });

  chrome.webNavigation.onErrorOccurred.addListener((details) => {
    if (details.frameId !== 0) return;
    const norm = normalizeFileUrl(details.url);
    if (!norm) return;
    if (!details.error.includes("FILE_NOT_FOUND")) return;
    void chrome.storage.session.set({ [failKey(details.tabId)]: norm.key });
    void patchEntryByKey(norm.key, { missing: true, missingCheckedAt: Date.now() });
  });

  chrome.runtime.onMessage.addListener(
    (msg: ReportHubMsg, sender, sendResponse: (r: MsgResponse | OperationResult) => void) => {
      if (sender.id !== chrome.runtime.id) return;
      if (!msg || typeof msg !== "object" || !RH_TYPES.has(msg.type)) return;
      void (async () => {
        try {
          await schemaReady;
          const settings = await getSettings();
            switch (msg.type) {
            case "collapse-hub-tabs": {
              if (!Number.isInteger(msg.windowId) || !Number.isInteger(msg.hubTabId) || !isHubKindScope(msg.kindScope)) {
                throw new Error("Invalid hub tab strip request");
              }
              sendResponse(
                await queueTabstripOperation(msg.windowId, () =>
                  collapseHubTabs(settings, msg.windowId, msg.hubTabId, msg.kindScope)
                )
              );
              break;
            }
            case "expand-hub-tabs": {
              if (!Number.isInteger(msg.windowId) || !Number.isInteger(msg.hubTabId) || !isHubKindScope(msg.kindScope)) {
                throw new Error("Invalid hub tab strip request");
              }
              sendResponse(await queueTabstripOperation(msg.windowId, () => expandHubTabs(msg.windowId, msg.kindScope)));
              break;
            }
            case "close-duplicate-hub-tabs": {
              if (!Number.isInteger(msg.windowId) || !Number.isInteger(msg.hubTabId) || !isHubKindScope(msg.kindScope)) {
                throw new Error("Invalid hub tab strip request");
              }
              sendResponse(
                await queueTabstripOperation(msg.windowId, () =>
                  closeDuplicateHubTabs(settings, msg.windowId, msg.hubTabId, msg.kindScope)
                )
              );
              break;
            }
            case "close-all-hub-tabs": {
              if (!Number.isInteger(msg.windowId) || !Number.isInteger(msg.hubTabId) || !isHubKindScope(msg.kindScope)) {
                throw new Error("Invalid hub tab strip request");
              }
              sendResponse(
                await queueTabstripOperation(msg.windowId, () =>
                  closeAllHubTabs(settings, msg.windowId, msg.hubTabId, msg.kindScope)
                )
              );
              break;
            }
            case "close-blank-hub-tabs": {
              if (!Number.isInteger(msg.windowId) || !Number.isInteger(msg.hubTabId)) {
                throw new Error("Invalid hub tab strip request");
              }
              sendResponse(
                await queueTabstripOperation(msg.windowId, async () => ({
                  changed: await closeBlankHubTabs(msg.windowId, msg.hubTabId),
                  skipped: [],
                  failed: []
                }))
              );
              break;
            }
            case "organize-tabs":
              sendResponse({ ok: true, count: await organizeTabs(settings, msg.collapse) });
              break;
            case "toggle-collapse": {
              const state = await toggleCollapse(settings);
              sendResponse({ ok: state !== null, count: state === true ? 1 : 0 });
              break;
            }
            case "save-tabset": {
              const set = await saveCurrentTabSet(msg.name, settings);
              sendResponse({ ok: set !== null, count: set?.urls.length ?? 0 });
              break;
            }
            case "open-tabset":
              sendResponse({ ok: true, count: await openTabSet(msg.id, settings) });
              break;
            case "close-duplicate-tabs":
              sendResponse({ ok: true, count: await closeDuplicateTabs(settings) });
              break;
            case "close-report-tabs":
              sendResponse({ ok: true, count: await closeReportTabs(settings) });
              break;
            case "discard-report-tabs":
              sendResponse({ ok: true, count: await discardReportTabs(settings) });
              break;
            case "undo-close": {
              const restored = await undoLastClose(settings);
              sendResponse({ ok: restored !== null, count: restored ?? 0 });
              break;
            }
            case "open-hub-dashboard":
              await chrome.tabs.create({
                url: chrome.runtime.getURL("src/dashboard/dashboard.html")
              });
              sendResponse({ ok: true, count: 1 });
              break;
            case "open-entries":
              sendResponse({ ok: true, count: await openEntries(msg.urls, settings) });
              break;
            case "run-backfill": {
              const count = await backfillFromHistory();
              await patchMeta({ backfillDoneAt: Date.now() });
              sendResponse({ ok: true, count });
              break;
            }
          }
        } catch (e) {
          sendResponse({ ok: false, error: String(e) });
        }
      })();
      return true;
    }
  );
}

/** Toolbar badge = number of open report tabs (all windows). */
async function updateBadge(): Promise<void> {
  try {
    const settings = await getSettings();
    const count = (await listReportTabs(settings, true)).length;
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : "" });
  } catch {
    // ignore (e.g. during shutdown)
  }
}

let badgeTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleBadgeUpdate(): void {
  if (badgeTimer) clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => {
    badgeTimer = undefined;
    void updateBadge();
  }, UPDATE_DEBOUNCE_MS);
}

function scheduleTabUpdated(tabId: number): void {
  const pending = updateTimers.get(tabId);
  if (pending) clearTimeout(pending);
  updateTimers.set(
    tabId,
    setTimeout(() => {
      updateTimers.delete(tabId);
      void (async () => {
        try {
          await schemaReady;
          const tab = await chrome.tabs.get(tabId);
          const signature = `${tabId}:${tab.url ?? ""}`;
          const previous = lastSignatures.get(tabId);
          if (
            previous?.signature === signature &&
            Date.now() - previous.at < UPDATE_DEBOUNCE_MS
          ) {
            return;
          }
          lastSignatures.set(tabId, { signature, at: Date.now() });
          await handleTabCompleted(tabId, tab);
        } catch {
          // The tab may have closed during the debounce window.
        }
      })();
    }, UPDATE_DEBOUNCE_MS)
  );
}

async function handleTabCompleted(tabId: number, tab: chrome.tabs.Tab): Promise<void> {
  const settings = await getSettings();
  const norm = normalizeTarget(tab.url, settings);
  if (!norm) return;
  const serviceRules = await getServiceRules();
  const service = inferService(norm.url, norm.kind, serviceRules.rules);
  await replacementMigrations.get(tabId);
  const sess = await chrome.storage.session.get([
    visitKey(tabId),
    reloadKey(tabId),
    failKey(tabId),
    discardKey(tabId)
  ]);
  if (sess[failKey(tabId)] === norm.key) {
    await chrome.storage.session.remove([failKey(tabId), reloadKey(tabId)]);
    return;
  }
  const lastKey = sess[visitKey(tabId)] as string | undefined;
  const reloaded = Boolean(sess[reloadKey(tabId)]);
  const resumedFromDiscard = sess[discardKey(tabId)] === norm.key;
  const countVisit = !resumedFromDiscard && (lastKey !== norm.key || reloaded);
  await chrome.storage.session.set({ [visitKey(tabId)]: norm.key });
  await chrome.storage.session.remove([reloadKey(tabId), discardKey(tabId)]);
  await upsertVisit(
    {
      url: norm.url,
      path: norm.path,
      key: norm.key,
      kind: norm.kind,
      service,
      title: tab.title,
      at: Date.now(),
      source: "live",
      countVisit
    },
    settings
  );
  await enforceEntryCap();
}

async function backfillFromHistory(): Promise<number> {
  const settings = await getSettings();
  const items = await chrome.history.search({
    text: "",
    startTime: 0,
    maxResults: 100000
  });
  let imported = 0;
  for (const item of items) {
    const norm = normalizeFileUrl(item.url);
    if (!norm || !isTargetFile(norm, settings)) continue;
    const lastVisit = item.lastVisitTime ?? Date.now();
    let firstSeenAt = lastVisit;
    try {
      const visits = await chrome.history.getVisits({ url: item.url! });
      const times = visits.map((v) => v.visitTime).filter((t): t is number => t != null);
      if (times.length) firstSeenAt = Math.min(...times);
    } catch {
      // keep lastVisitTime
    }
    await upsertVisit(
      {
        url: norm.url,
        path: norm.path,
        key: norm.key,
        kind: "html",
        service: "other",
        title: item.title,
        at: lastVisit,
        source: "backfill",
        countVisit: false,
        firstSeenAt,
        visitCount: item.visitCount ?? 1
      },
      settings
    );
    imported++;
  }
  await enforceEntryCap();
  return imported;
}
