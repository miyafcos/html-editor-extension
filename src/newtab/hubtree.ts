import type { HubIndexGroupMatch, HubIndexRow } from "./hubindex";

export interface HubTreeLayout {
  category: string | null;
  source: string | null;
  year: string | null;
  month: string | null;
  tags: string[];
  expandedCategories: string[];
  treeCollapsed: boolean;
  tagsExpanded: boolean;
}

export function readHubTreeLayout(value?: Partial<HubTreeLayout>): HubTreeLayout {
  const category = typeof value?.category === "string" && value.category ? value.category : null;
  const strings = (items: unknown) => Array.isArray(items)
    ? [...new Set(items.filter((item): item is string => typeof item === "string" && Boolean(item)))]
    : [];
  return {
    category,
    source: category && typeof value?.source === "string" ? value.source : null,
    year: typeof value?.year === "string" && /^\d{4}$/.test(value.year) ? value.year : null,
    month: typeof value?.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value.month) ? value.month : null,
    tags: strings(value?.tags),
    expandedCategories: strings(value?.expandedCategories),
    treeCollapsed: value?.treeCollapsed === true,
    tagsExpanded: value?.tagsExpanded === true,
  };
}

export interface HubBrowseMatch extends HubIndexGroupMatch {
  url: string;
  identity: string | null;
  month: string;
}

interface HubTreeBucket {
  matches: HubBrowseMatch[];
  sources: Map<string, HubBrowseMatch[]>;
}

export interface HubBrowseIndex {
  matches: HubBrowseMatch[];
  categories: Map<string, HubTreeBucket>;
  months: Map<string, HubBrowseMatch[]>;
  tags: Map<string, HubBrowseMatch[]>;
  vocabulary: Map<string, number>;
  sourceTags: Map<string, Map<string, number>>;
  documents: Map<string, HubIndexRow>;
  sourceDocs: Map<string, HubIndexRow[]>;
  versions: Map<string, HubIndexRow[]>;
  times: Map<string, number>;
}

interface FacetCount {
  value: string;
  count: number;
}

interface TreeNode extends FacetCount {
  latest: string;
  time: number;
}

export interface HubTreeCategory extends TreeNode {
  sources: TreeNode[];
}

const byLabel = new Intl.Collator("ja");

export function hubMonth(row: HubIndexRow): string {
  return /^\d{4}-(0[1-9]|1[0-2])-\d{2}/.test(row.m)
    ? row.m.slice(0, 7)
    : new Date(row.m).toISOString().slice(0, 7);
}

function append<Key, Value>(map: Map<Key, Value[]>, key: Key, value: Value) {
  const existing = map.get(key);
  if (existing) existing.push(value);
  else map.set(key, [value]);
}

function increment(counts: Map<string, number>, key: string) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

/** The input matches are the latest kept copies, in newest-first order. */
export function buildHubBrowseIndex(
  matches: HubBrowseMatch[], rows: HubIndexRow[], includeExcluded: boolean
): HubBrowseIndex {
  const categories = new Map<string, HubTreeBucket>();
  const months = new Map<string, HubBrowseMatch[]>();
  const tags = new Map<string, HubBrowseMatch[]>();
  for (const match of matches) {
    const { row, month } = match;
    let category = categories.get(row.c);
    if (!category) {
      category = { matches: [], sources: new Map() };
      categories.set(row.c, category);
    }
    category.matches.push(match);
    append(category.sources, row.s ?? "", match);
    append(months, month, match);
    for (const tag of new Set(row.g)) append(tags, tag, match);
  }

  const vocabulary = new Map<string, number>();
  const sourceTags = new Map<string, Map<string, number>>();
  const documents = new Map<string, HubIndexRow>();
  const sourceDocs = new Map<string, HubIndexRow[]>();
  const versions = new Map<string, HubIndexRow[]>();
  const times = new Map<string, number>();
  for (const row of rows) {
    const uniqueTags = new Set(row.g);
    for (const tag of uniqueTags) increment(vocabulary, tag);
    const source = row.s;
    if (source && uniqueTags.size) {
      let counts = sourceTags.get(source);
      if (!counts) {
        counts = new Map();
        sourceTags.set(source, counts);
      }
      for (const tag of uniqueTags) increment(counts, tag);
    }
    if (!includeExcluded && (row.r === "disposable" || row.k === "converted")) continue;
    documents.set(row.i, row);
    times.set(row.i, Date.parse(row.m));
    if (source) append(sourceDocs, source, row);
    if (row.gk) append(versions, row.gk, row);
  }
  return { matches, categories, months, tags, vocabulary, sourceTags, documents, sourceDocs, versions, times };
}

export function scopeHubBrowse(
  index: HubBrowseIndex, matchingIds: ReadonlySet<string> | null, ledgerIdentities: ReadonlySet<string>
): HubBrowseMatch[] {
  if (!matchingIds && !ledgerIdentities.size) return index.matches;
  return index.matches.filter(({ row, olderRows, identity }) => {
    const directMatch = !matchingIds || matchingIds.has(row.i);
    if (directMatch) return !identity || !ledgerIdentities.has(identity);
    return olderRows?.some((older) => matchingIds.has(older.i)) ?? false;
  });
}

function treeNode(
  value: string, matches: HubBrowseMatch[], scope: ReadonlySet<HubBrowseMatch> | null, index: HubBrowseIndex
): TreeNode | null {
  let count = 0;
  let latest: HubBrowseMatch | undefined;
  if (!scope) {
    count = matches.length;
    latest = matches[0];
  } else {
    for (const match of matches) {
      if (!scope.has(match)) continue;
      latest ??= match;
      count++;
    }
  }
  return latest ? { value, count, latest: latest.row.m, time: index.times.get(latest.row.i) ?? 0 } : null;
}

function byNewest(left: TreeNode, right: TreeNode): number {
  return right.time - left.time || byLabel.compare(left.value, right.value);
}

function countBuckets(
  buckets: Map<string, HubBrowseMatch[]>, scope: ReadonlySet<HubBrowseMatch> | null
): FacetCount[] {
  const results: FacetCount[] = [];
  for (const [value, matches] of buckets) {
    const count = scope ? matches.reduce((n, match) => n + Number(scope.has(match)), 0) : matches.length;
    if (count) results.push({ value, count });
  }
  return results;
}

export function readHubTree(index: HubBrowseIndex, scope: ReadonlySet<HubBrowseMatch> | null) {
  const categories: HubTreeCategory[] = [];
  for (const [value, bucket] of index.categories) {
    const category = treeNode(value, bucket.matches, scope, index);
    if (!category) continue;
    const sources = [...bucket.sources].flatMap(([name, matches]) => treeNode(name, matches, scope, index) ?? []);
    categories.push({ ...category, sources: sources.sort(byNewest) });
  }
  const tags = countBuckets(index.tags, scope)
    .sort((a, b) => b.count - a.count || byLabel.compare(a.value, b.value));
  return { categories: categories.sort(byNewest), tags };
}

export function readHubMonths(index: HubBrowseIndex, scope: ReadonlySet<HubBrowseMatch> | null): FacetCount[] {
  return countBuckets(index.months, scope).sort((a, b) => b.value.localeCompare(a.value));
}

/** Start with the smallest applicable list while keeping the catalog's date order. */
export function filterHubTree(
  index: HubBrowseIndex, scope: ReadonlySet<HubBrowseMatch> | null, layout: Pick<HubTreeLayout, "category" | "source" | "tags">
): HubBrowseMatch[] {
  const { category, source, tags } = layout;
  if (category === null && tags.length === 0) return scope ? [...scope] : index.matches;
  let candidates = index.matches;
  const categoryBucket = category === null ? undefined : index.categories.get(category);
  if (category !== null) candidates = (source === null
    ? categoryBucket?.matches
    : categoryBucket?.sources.get(source)) ?? [];
  for (const tag of tags) {
    const matches = index.tags.get(tag) ?? [];
    if (matches.length < candidates.length) candidates = matches;
  }
  const remaining = scope && scope.size < candidates.length ? [...scope] : candidates;
  return remaining.filter((match) => (!scope || scope.has(match)) &&
    (category === null || match.row.c === category) &&
    (source === null || (match.row.s ?? "") === source) &&
    tags.every((tag) => match.row.g.includes(tag)));
}

export function filterHubMonth(matches: HubBrowseMatch[], month: string | null): HubBrowseMatch[] {
  return month ? matches.filter((match) => match.month === month) : matches;
}

export interface HubSelection {
  ids: string[];
  anchor: string | null;
  focus: string | null;
  limited: boolean;
}

export const EMPTY_HUB_SELECTION: HubSelection = { ids: [], anchor: null, focus: null, limited: false };

export function selectHubDocument(
  current: HubSelection, order: string[], id: string, add: boolean, range: boolean, limit: number
): HubSelection {
  const position = order.indexOf(id);
  if (position < 0) return current;
  const anchor = current.anchor ? order.indexOf(current.anchor) : -1;
  let ids: string[];
  if (range && anchor >= 0) {
    const slice = order.slice(Math.min(position, anchor), Math.max(position, anchor) + 1);
    ids = add ? [...new Set([...current.ids, ...slice])] : slice;
  } else if (add) {
    ids = current.ids.includes(id) ? current.ids.filter((value) => value !== id) : [...current.ids, id];
  } else {
    ids = current.ids.length === 1 && current.ids[0] === id ? [] : [id];
  }
  if (ids.length > limit) return { ...current, limited: true };
  return ids.length === 0 ? EMPTY_HUB_SELECTION : {
    ids,
    anchor: range && anchor >= 0 ? current.anchor : id,
    focus: ids.includes(id) ? id : ids.at(-1) ?? null,
    limited: false
  };
}

export function suggestedHubTags(index: HubBrowseIndex, selected: HubIndexRow[], input: string): string[] {
  if (selected.length === 0) return [];
  const keyOf = (tag: string) => tag.trim().normalize("NFKC").trim();
  const prefix = keyOf(input).toLowerCase();
  const selectedKeys = selected.map((row) => new Set(row.g.map(keyOf)));
  const sources = new Set(selected.flatMap((row) => row.s ? [row.s] : []));
  const ranked = [...index.vocabulary].flatMap(([tag, count]) => {
    const key = keyOf(tag);
    if (!key.toLowerCase().startsWith(prefix) || selectedKeys.every((keys) => keys.has(key))) return [];
    let local = 0;
    for (const source of sources) local += index.sourceTags.get(source)?.get(tag) ?? 0;
    return [{ tag, key, count, local }];
  });
  ranked.sort((a, b) => b.local - a.local || b.count - a.count || byLabel.compare(a.tag, b.tag));
  const found = new Set<string>();
  return ranked.flatMap(({ tag, key }) => {
    if (found.has(key)) return [];
    found.add(key);
    return [tag];
  });
}

export function relatedHubDocuments(
  index: HubBrowseIndex, focus: HubIndexRow, selectedIds: string[],
  scope: ReadonlySet<HubBrowseMatch> | null, layout: Pick<HubTreeLayout, "category" | "source" | "month">
) {
  const selected = new Set(selectedIds);
  const byTime = (left: HubIndexRow, right: HubIndexRow) =>
    (index.times.get(right.i) ?? 0) - (index.times.get(left.i) ?? 0);
  const time = index.times.get(focus.i) ?? 0;
  const distance = (row: HubIndexRow) => Math.abs(time - (index.times.get(row.i) ?? 0));
  const near = (focus.s ? index.sourceDocs.get(focus.s) ?? [] : [])
    .filter((row) => !selected.has(row.i))
    .sort((left, right) => distance(left) - distance(right) || byTime(left, right))
    .slice(0, 8);
  const versions = (focus.gk ? index.versions.get(focus.gk) ?? [] : [])
    .filter((row) => !selected.has(row.i)).sort(byTime);
  const tags = new Set(selectedIds.flatMap((id) => index.documents.get(id)?.g ?? []));
  const sharedTags = [...tags].flatMap((tag) => {
    const count = filterHubMonth(filterHubTree(index, scope, { ...layout, tags: [tag] }), layout.month).length;
    return count ? [{ value: tag, count }] : [];
  }).sort((a, b) => b.count - a.count || byLabel.compare(a.value, b.value));
  return { near, versions, sharedTags };
}
