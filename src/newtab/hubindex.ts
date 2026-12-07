export interface HubIndexRow {
  i: string;
  t: string;
  d: string;
  c: string;
  g: string[];
  m: string;
  p: string;
  r?: "knowledge" | "log" | "disposable" | "unclassified";
  s?: string;
  k?: "converted";
  gk?: string;
  gn?: number;
  gl?: boolean;
}

export interface HubIndexSnapshot {
  sourceUrl: string;
  rows: HubIndexRow[];
  fetchedAt: number;
}

export interface HubIndexMatch {
  row: HubIndexRow;
  score: number;
}

export interface HubIndexGroupMatch extends HubIndexMatch {
  olderRows?: HubIndexRow[];
}

interface HubIndexCache extends HubIndexSnapshot {
  version: number;
}

interface HubIndexSettings {
  sourceUrl?: unknown;
}

export const HUB_INDEX_CACHE_KEY = "hubIndex";
export const HUB_INDEX_SETTINGS_KEY = "hubIndex:settings";
// No built-in index location: the published build must not carry anyone's file path. An install that
// already loaded an index keeps it through the cache's source, which loadHubIndex saves as a setting.
const HUB_INDEX_TTL_MS = 6 * 60 * 60 * 1000;
// Older caches were projected without rank, source and version metadata.
const HUB_INDEX_CACHE_VERSION = 2;
// ponytail: hard row cap so a broken index cannot hang the new tab; the hub passed 10,000 rows
// (21,907 on 2026-12-07) and the old cap silently dropped the whole index. Raise again or page the
// index if the hub grows past this.
const MAX_ROWS = 100_000;
const MAX_TEXT_LENGTH = 2_000;
const pendingLoads = new Map<string, Promise<HubIndexSnapshot>>();
const sessionSnapshots = new Map<string, HubIndexSnapshot>();

function normalizedText(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

function buildSearchFields(row: HubIndexRow) {
  return {
    title: normalizedText(row.t),
    tags: row.g.map(normalizedText),
    description: normalizedText(row.d),
    category: normalizedText(row.c),
    source: normalizedText(row.s ?? "")
  };
}

const searchFields = new WeakMap<HubIndexRow, ReturnType<typeof buildSearchFields>>();

function indexedSearchFields(row: HubIndexRow) {
  let fields = searchFields.get(row);
  if (!fields) {
    fields = buildSearchFields(row);
    searchFields.set(row, fields);
  }
  return fields;
}

function validText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_TEXT_LENGTH;
}

function safeRelativeHtmlPath(path: string, id: string): boolean {
  const normalized = path.replaceAll("\\", "/");
  if (!normalized || normalized.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(normalized)) return false;
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return false;
  const file = segments.at(-1) ?? "";
  return new RegExp(`__${id}\\.html?$`, "i").test(file);
}

function projectRow(value: unknown): HubIndexRow | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<Record<keyof HubIndexRow, unknown>>;
  if (typeof row.i !== "string" || !/^[0-9a-f]{12}$/i.test(row.i)) return null;
  if (!validText(row.t) || !validText(row.d) || !validText(row.c) || !validText(row.m) || !validText(row.p)) return null;
  if (!row.t.trim() || !row.c.trim() || !row.m.trim() || !Number.isFinite(Date.parse(row.m))) return null;
  if (!Array.isArray(row.g) || !row.g.every(validText)) return null;
  if (!safeRelativeHtmlPath(row.p, row.i)) return null;
  const projected: HubIndexRow = {
    i: row.i.toLowerCase(),
    t: row.t,
    d: row.d,
    c: row.c.trim().normalize("NFC"),
    g: row.g.map((tag) => tag.trim().normalize("NFC")).filter(Boolean),
    m: row.m,
    p: row.p.replaceAll("\\", "/")
  };
  if (row.r === "knowledge" || row.r === "log" || row.r === "disposable" || row.r === "unclassified") {
    projected.r = row.r;
  }
  if (validText(row.s) && row.s.trim()) projected.s = row.s.trim().normalize("NFC");
  if (row.k === "converted") projected.k = row.k;
  if (validText(row.gk) && row.gk.trim()) projected.gk = row.gk;
  if (typeof row.gn === "number" && Number.isSafeInteger(row.gn) && row.gn >= 2 && row.gn <= MAX_ROWS) {
    projected.gn = row.gn;
  }
  if (typeof row.gl === "boolean") projected.gl = row.gl;
  indexedSearchFields(projected);
  return projected;
}

function projectRows(value: unknown): HubIndexRow[] | null {
  if (!Array.isArray(value) || value.length > MAX_ROWS) return null;
  const rows: HubIndexRow[] = [];
  for (const valueRow of value) {
    const row = projectRow(valueRow);
    if (!row) return null;
    rows.push(row);
  }
  return rows;
}

function allowedFileUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "file:" || url.host) return null;
    const decodedPath = decodeURIComponent(url.pathname);
    if (!/^\/[a-z]:\//i.test(decodedPath) || /^\/g:/i.test(decodedPath) || decodedPath.includes("\\")) return null;
    return url.href;
  } catch {
    return null;
  }
}

function readSourceUrl(settings: unknown, cache?: unknown): string | null {
  const configured = settings && typeof settings === "object"
    ? (settings as HubIndexSettings).sourceUrl
    : undefined;
  if (typeof configured === "string" && configured.trim()) return allowedFileUrl(configured.trim());
  const remembered = cache && typeof cache === "object" ? (cache as Partial<HubIndexCache>).sourceUrl : undefined;
  return typeof remembered === "string" && remembered.trim() ? allowedFileUrl(remembered.trim()) : null;
}

function hasConfiguredSource(settings: unknown): boolean {
  const configured = settings && typeof settings === "object" ? (settings as HubIndexSettings).sourceUrl : undefined;
  return typeof configured === "string" && Boolean(configured.trim());
}

export function isHubIndexSnapshotFresh(snapshot: HubIndexSnapshot, now = Date.now()): boolean {
  return Number.isFinite(snapshot.fetchedAt) && snapshot.fetchedAt <= now && now - snapshot.fetchedAt < HUB_INDEX_TTL_MS;
}

function readCache(value: unknown, sourceUrl: string, now: number): HubIndexSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const cache = value as Partial<HubIndexCache>;
  if (cache.version !== HUB_INDEX_CACHE_VERSION || cache.sourceUrl !== sourceUrl) return null;
  if (typeof cache.fetchedAt !== "number" || !Number.isFinite(cache.fetchedAt)) return null;
  if (!isHubIndexSnapshotFresh(cache as HubIndexSnapshot, now)) return null;
  const rows = projectRows(cache.rows);
  return rows ? { sourceUrl, rows, fetchedAt: cache.fetchedAt } : null;
}

async function fetchHubIndex(sourceUrl: string): Promise<HubIndexSnapshot> {
  try {
    const response = await fetch(sourceUrl, { cache: "no-store" });
    if (!response.ok) throw new Error(`Hub index fetch failed: ${response.status}`);
    const rows = projectRows(await response.json());
    if (!rows) throw new Error("Hub index has an invalid shape");
    const snapshot: HubIndexSnapshot = { sourceUrl, rows, fetchedAt: Date.now() };
    const cache: HubIndexCache = { ...snapshot, version: HUB_INDEX_CACHE_VERSION };
    try {
      await chrome.storage.local.set({ [HUB_INDEX_CACHE_KEY]: cache });
    } catch {
      // The live result remains usable when caching is unavailable.
    }
    return snapshot;
  } catch {
    return { sourceUrl, rows: [], fetchedAt: Date.now() };
  }
}

export async function loadHubIndex(): Promise<HubIndexSnapshot | null> {
  try {
    const stored = await chrome.storage.local.get([HUB_INDEX_SETTINGS_KEY, HUB_INDEX_CACHE_KEY]);
    const sourceUrl = readSourceUrl(stored[HUB_INDEX_SETTINGS_KEY], stored[HUB_INDEX_CACHE_KEY]);
    if (!sourceUrl) return null;
    if (!hasConfiguredSource(stored[HUB_INDEX_SETTINGS_KEY])) {
      try {
        await chrome.storage.local.set({ [HUB_INDEX_SETTINGS_KEY]: { sourceUrl } });
      } catch {
        // The cache still names the source until a later load can save it.
      }
    }
    const remembered = sessionSnapshots.get(sourceUrl);
    if (remembered && isHubIndexSnapshotFresh(remembered)) return remembered;
    sessionSnapshots.delete(sourceUrl);
    const cached = readCache(stored[HUB_INDEX_CACHE_KEY], sourceUrl, Date.now());
    if (cached) {
      sessionSnapshots.set(sourceUrl, cached);
      return cached;
    }
    const pending = pendingLoads.get(sourceUrl);
    if (pending) return pending;
    const request = fetchHubIndex(sourceUrl)
      .then((snapshot) => {
        sessionSnapshots.set(sourceUrl, snapshot);
        return snapshot;
      })
      .finally(() => pendingLoads.delete(sourceUrl));
    pendingLoads.set(sourceUrl, request);
    return request;
  } catch {
    return null;
  }
}

export async function refreshHubIndex(sourceUrl: string): Promise<HubIndexSnapshot | null> {
  const snapshot = await fetchHubIndex(sourceUrl);
  if (!snapshot.rows.length) return null;
  sessionSnapshots.set(sourceUrl, snapshot);
  return snapshot;
}

export async function invalidateHubIndexCache(sourceUrl: string): Promise<void> {
  sessionSnapshots.delete(sourceUrl);
  try {
    await chrome.storage.local.remove(HUB_INDEX_CACHE_KEY);
  } catch {
    // The current tab already has the confirmed tags.
  }
}

function includeHubIndexRow(row: HubIndexRow, includeExcluded: boolean): boolean {
  return includeExcluded || (row.r !== "disposable" && row.k !== "converted");
}

export function searchHubIndex(rows: HubIndexRow[], query: string, includeExcluded = false): HubIndexMatch[] {
  const text = normalizedText(query).trim();
  if (!text) return [];
  const terms = new Set(text.split(/\s+/));
  const matches: HubIndexMatch[] = [];
  for (const row of rows) {
    if (!includeHubIndexRow(row, includeExcluded)) continue;
    const { title, tags, description, category, source } = indexedSearchFields(row);
    let score = 0;
    for (const term of terms) {
      if (title.includes(term)) score += 4;
      else if (tags.some((tag) => tag.includes(term))) score += 3;
      else if (description.includes(term)) score += 2;
      else if (category.includes(term) || source.includes(term)) score += 1;
      else {
        score = 0;
        break;
      }
    }
    if (score) matches.push({ row, score });
  }
  return matches.sort((left, right) => right.score - left.score);
}

/** Rows newest first, for browsing without a query. */
export function recentHubIndexRows(rows: HubIndexRow[], includeExcluded = false): HubIndexMatch[] {
  return rows
    .filter((row) => includeHubIndexRow(row, includeExcluded))
    .map((row) => ({ row, score: 0, at: Date.parse(row.m) }))
    .sort((left, right) => right.at - left.at)
    .map(({ row, score }) => ({ row, score }));
}

/**
 * Keep a group's highest-scoring match and show it under the newest version that passes the
 * current filter (not the index's own latest, which may be excluded as disposable/converted).
 */
export function groupHubIndexMatches(
  rows: HubIndexRow[],
  matches: HubIndexMatch[],
  includeExcluded = false
): HubIndexGroupMatch[] {
  const members = new Map<string, HubIndexRow[]>();
  for (const row of rows) {
    if (!row.gk || !includeHubIndexRow(row, includeExcluded)) continue;
    const list = members.get(row.gk);
    if (list) list.push(row);
    else members.set(row.gk, [row]);
  }
  const groups = new Map<string, { latest?: HubIndexRow; older: HubIndexRow[] }>();
  for (const [gk, list] of members) {
    const sorted = list
      .map((row) => ({ row, at: Date.parse(row.m) || 0 }))
      .sort((left, right) => right.at - left.at)
      .map(({ row }) => row);
    groups.set(gk, { latest: sorted[0], older: sorted.slice(1) });
  }

  const seen = new Set<string>();
  const result: HubIndexGroupMatch[] = [];
  for (const match of matches) {
    const { gk } = match.row;
    if (!gk) {
      result.push(match);
      continue;
    }
    const group = groups.get(gk);
    if (!group?.latest || seen.has(gk)) continue;
    seen.add(gk);
    result.push({
      row: group.latest,
      score: match.score,
      olderRows: group.older
    });
  }
  return result;
}

export function findHubIndexRowById(snapshot: unknown, id: string, settings?: unknown): HubIndexRow | null {
  if (!/^[0-9a-f]{12}$/i.test(id) || !snapshot || typeof snapshot !== "object") return null;
  const sourceUrl = readSourceUrl(settings, snapshot);
  const cache = snapshot as Partial<HubIndexCache>;
  if (!sourceUrl || cache.sourceUrl !== sourceUrl || !isHubIndexSnapshotFresh(cache as HubIndexSnapshot)) return null;
  const rows = cache.rows;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) return null;
  const normalizedId = id.toLowerCase();
  const candidate = rows.find((row) => (
    row && typeof row === "object" &&
    typeof (row as { i?: unknown }).i === "string" &&
    (row as { i: string }).i.toLowerCase() === normalizedId
  ));
  return candidate ? projectRow(candidate) : null;
}

export function hubIndexRowUrl(row: HubIndexRow, sourceUrl: string): string | null {
  const safeSource = allowedFileUrl(sourceUrl);
  if (!safeSource || !safeRelativeHtmlPath(row.p, row.i)) return null;
  try {
    const root = new URL("../", safeSource);
    const relative = row.p.split("/").map((segment) => encodeURIComponent(segment)).join("/");
    const target = new URL(relative, root);
    if (!allowedFileUrl(target.href) || !target.href.startsWith(root.href)) return null;
    return target.href;
  } catch {
    return null;
  }
}

export function hubIndexIdentityFromPath(path: string): string | null {
  try {
    const decoded = decodeURIComponent(path).replaceAll("\\", "/");
    const file = decoded.split("/").at(-1)?.toLowerCase().normalize("NFC") ?? "";
    const match = file.match(/__([0-9a-f]{12})\.html?$/i);
    return match ? `${file}|${match[1].toLowerCase()}` : null;
  } catch {
    return null;
  }
}
