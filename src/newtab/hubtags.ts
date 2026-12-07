import type { HubIndexRow } from "./hubindex";

export const HUB_TAGS_URL = "http://127.0.0.1:8993/api/tags";
export const HUB_TAG_BATCH_LIMIT = 500;

export interface HubTagChange {
  ids: string[];
  add: string[];
  remove: string[];
}

export interface HubTagUpdate {
  i: string;
  g: string[];
}

export class HubTagError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Hub tag update failed");
    this.status = status;
  }

  get unavailable(): boolean {
    return [0, 403, 405, 503].includes(this.status);
  }
}

export function normalizedHubTag(value: string): string | null {
  if (/[\p{Cc}\p{Cf}\p{Cs}\ufffd]/u.test(value)) return null;
  const tag = value.trim().normalize("NFKC").trim();
  const length = [...tag].length;
  return length >= 1 && length <= 24 ? tag : null;
}

function sameTags(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((tag, index) => tag === right[index]);
}

export function preferredHubTag(value: string, vocabulary: ReadonlyMap<string, number>): string | null {
  const key = normalizedHubTag(value);
  if (!key) return null;
  const label = value.trim();
  if (vocabulary.has(label)) return label;
  let preferred = key;
  let count = 0;
  for (const [spelling, uses] of vocabulary) {
    if (uses > count && normalizedHubTag(spelling) === key) {
      preferred = spelling;
      count = uses;
    }
  }
  return preferred;
}

export function projectHubTagChanges(rows: HubIndexRow[], changes: readonly HubTagChange[]): HubIndexRow[] {
  if (changes.length === 0) return rows;
  const byId = new Map<string, { add: [string, string][]; remove: Set<string> }[]>();
  for (const { ids, add, remove } of changes) {
    const operation = {
      add: add.map((tag): [string, string] => [normalizedHubTag(tag) ?? tag, tag]),
      remove: new Set(remove.map((tag) => normalizedHubTag(tag) ?? tag))
    };
    for (const id of ids) {
      const existing = byId.get(id);
      if (existing) existing.push(operation);
      else byId.set(id, [operation]);
    }
  }
  return rows.map((row) => {
    const operations = byId.get(row.i);
    if (!operations) return row;
    let g = row.g;
    for (const { remove, add } of operations) {
      g = g.filter((tag) => !remove.has(normalizedHubTag(tag) ?? tag));
      const keys = new Set(g.map((tag) => normalizedHubTag(tag) ?? tag));
      for (const [key, label] of add) {
        if (!keys.has(key)) g.push(label);
        keys.add(key);
      }
    }
    return sameTags(row.g, g) ? row : { ...row, g };
  });
}

export function confirmHubTagChange(rows: HubIndexRow[], updates: HubTagUpdate[]): HubIndexRow[] {
  const tags = new Map(updates.map(({ i, g }) => [i, g]));
  return rows.map((row) => {
    const g = tags.get(row.i);
    return g && !sameTags(row.g, g) ? { ...row, g } : row;
  });
}

export interface HubTagQueue {
  sourceUrl: string;
  changes: HubTagChange[];
}

const HUB_TAG_QUEUE_KEY = "hubIndex:pendingTagEdits";

export function readHubTagQueue(): HubTagQueue | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(HUB_TAG_QUEUE_KEY) ?? "null");
    const strings = (items: unknown) => Array.isArray(items) && items.every((item) => typeof item === "string");
    return value && typeof value.sourceUrl === "string" && Array.isArray(value.changes) &&
      value.changes.every((op: HubTagChange) => op && strings(op.ids) && strings(op.add) && strings(op.remove))
      ? value : null;
  } catch {
    return null;
  }
}

export function rememberHubTagQueue(queue: HubTagQueue | null): void {
  try {
    sessionStorage.setItem(HUB_TAG_QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // The open tab retains the overlays in memory.
  }
}

export type HubTagStatus = { state: "ready"; pending: boolean } | { state: "offline" | "denied" };
export type HubTagResult = { status: 200; rows: HubTagUpdate[] } | { status: 202; add: string[] };

export async function readHubTagStatus(): Promise<HubTagStatus> {
  try {
    const response = await fetch(HUB_TAGS_URL, {
      cache: "no-store", credentials: "omit", redirect: "error",
      signal: AbortSignal.timeout(3000)
    });
    if (response.status === 403) return { state: "denied" };
    if (response.ok) {
      const data = await response.json();
      if (data?.writable === true) return { state: "ready", pending: data.pending === true };
    }
  } catch {
    // Browsing the local index does not need the tag server.
  }
  return { state: "offline" };
}

export async function writeHubTags(change: HubTagChange): Promise<HubTagResult> {
  let response: Response;
  try {
    response = await fetch(HUB_TAGS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
      cache: "no-store", credentials: "omit", redirect: "error",
      signal: AbortSignal.timeout(30000)
    });
  } catch {
    throw new HubTagError(0);
  }
  if (response.status !== 200 && response.status !== 202) throw new HubTagError(response.status);
  let rows: unknown;
  try {
    rows = await response.json();
  } catch {
    throw new HubTagError(500);
  }
  if (response.status === 202) {
    const ack = rows as { queued?: unknown; add?: unknown } | null;
    if (ack?.queued !== true || !Array.isArray(ack.add) || !ack.add.every((tag) => typeof tag === "string")) {
      throw new HubTagError(500);
    }
    return { status: 202, add: ack.add };
  }
  const remaining = new Set(change.ids);
  if (!Array.isArray(rows) || !rows.every((row) =>
    row && remaining.delete(row.i) &&
    Array.isArray(row.g) && row.g.every((tag: unknown) => typeof tag === "string")
  ) || remaining.size > 0) throw new HubTagError(500);
  return { status: 200, rows };
}
