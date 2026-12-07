import { useMemo } from "react";
import type { HubBrowseIndex, HubBrowseMatch, HubTreeLayout } from "./hubtree";
import { readHubMonths, readHubTree } from "./hubtree";
import { S } from "./strings";

const labels = S.hubIndex;
const countFormat = new Intl.NumberFormat("ja-JP");
const formattedCount = (count: number) => countFormat.format(count);
const sourceLabel = (source: string) => source || labels.noSource;

function TreeNodeDate({ latest }: { latest: string }) {
  const date = /^\d{4}-\d{2}-\d{2}/.test(latest) ? latest : new Date(latest).toISOString();
  return <time dateTime={latest} title={labels.lastUpdated(date.slice(0, 10))}>{date.slice(5, 10).replace("-", "/")}</time>;
}

type ChangeLayout = (patch: Partial<HubTreeLayout>) => void;

export function HubTree({
  index, scope, layout, onLayout
}: {
  index: HubBrowseIndex;
  scope: ReadonlySet<HubBrowseMatch> | null;
  layout: HubTreeLayout;
  onLayout: ChangeLayout;
}) {
  const { categories, tags } = useMemo(() => readHubTree(index, scope), [index, scope]);
  const expanded = new Set(layout.expandedCategories);
  return (
    <aside className="hub-tree" aria-label={labels.tree} id="hub-index-tree" data-testid="hub-index-tree">
      <div className="hub-tree-categories" role="group" aria-label={labels.classification}>
        {categories.map(({ value, count, latest, sources }) => {
          const open = expanded.has(value);
          const selected = layout.category === value && layout.source === null;
          return (
            <div className="hub-tree-category" key={value}>
              <div className="hub-tree-parent">
                <button
                  type="button"
                  className="hub-tree-disclosure"
                  data-testid={`hub-index-category-expand-${value}`}
                  aria-expanded={open}
                  aria-label={labels.disclosure(value, open)}
                  onClick={() => onLayout({ expandedCategories: open
                    ? layout.expandedCategories.filter((category) => category !== value)
                    : [...layout.expandedCategories, value] })}
                >
                  {open ? "▾" : "▸"}
                </button>
                <button
                  type="button"
                  className="hub-tree-node"
                  data-testid={`hub-index-category-${value}`}
                  aria-pressed={selected}
                  onClick={() => onLayout({
                    category: selected ? null : value, source: null,
                    expandedCategories: open ? layout.expandedCategories : [...layout.expandedCategories, value]
                  })}
                >
                  <span className="hub-tree-label" title={value}>{value}</span>
                  <span className="service-count">{formattedCount(count)}</span>
                  <TreeNodeDate latest={latest} />
                </button>
              </div>
              {open && (
                <div className="hub-tree-children" role="group" aria-label={value}>
                  {sources.map((source) => {
                    const active = layout.category === value && layout.source === source.value;
                    return (
                      <button
                        key={source.value}
                        type="button"
                        className="hub-tree-node"
                        data-testid={`hub-index-source-${source.value}`}
                        aria-pressed={active}
                        onClick={() => onLayout({ category: value, source: active ? null : source.value })}
                      >
                        <span className="hub-tree-label" title={sourceLabel(source.value)}>{sourceLabel(source.value)}</span>
                        <span className="service-count">{formattedCount(source.count)}</span>
                        <TreeNodeDate latest={source.latest} />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="hub-tree-tags">
        <button
          className="hub-tree-node hub-tree-tags-toggle"
          type="button"
          data-testid="hub-index-tags-toggle"
          aria-expanded={layout.tagsExpanded}
          onClick={() => onLayout({ tagsExpanded: !layout.tagsExpanded })}
        >
          <span aria-hidden="true">{layout.tagsExpanded ? "▾" : "▸"}</span>
          <span className="hub-tree-label">{labels.tags}</span>
          <span className="service-count">{labels.tagKinds(tags.length)}</span>
        </button>
        {layout.tagsExpanded && (
          <div className="hub-tree-children" role="group" aria-label={labels.tagFilter} data-testid="hub-index-tag-chips">
            {tags.map(({ value, count }) => {
              const selected = layout.tags.includes(value);
              return (
                <button
                  className="hub-tree-node"
                  key={value}
                  type="button"
                  data-testid={`hub-index-tag-${value}`}
                  aria-pressed={selected}
                  onClick={() => onLayout({ tags: selected ? layout.tags.filter((tag) => tag !== value) : [...layout.tags, value] })}
                >
                  <span className="hub-tree-label" title={value}>{value}</span>
                  <span className="service-count">{formattedCount(count)}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}

export function HubTreeToolbar({
  index, beforeMonth, layout, includeExcluded, onLayout, onIncludeExcluded
}: {
  index: HubBrowseIndex;
  beforeMonth: HubBrowseMatch[];
  layout: HubTreeLayout;
  includeExcluded: boolean;
  onLayout: ChangeLayout;
  onIncludeExcluded: (value: boolean) => void;
}) {
  const { months, years } = useMemo(() => {
    const scope = beforeMonth === index.matches ? null : new Set(beforeMonth);
    const months = readHubMonths(index, scope);
    const years = new Map<string, number>();
    for (const { value, count } of months) {
      const year = value.slice(0, 4);
      years.set(year, (years.get(year) ?? 0) + count);
    }
    return { months, years };
  }, [beforeMonth, index]);
  const preferredYear = layout.month?.slice(0, 4) ?? layout.year;
  const year = preferredYear && years.has(preferredYear) ? preferredYear : years.keys().next().value;
  return (
    <div className="hub-index-toolbar">
      <div className="hub-index-toolbar-line">
        <button
          className="service-chip"
          type="button"
          data-testid="hub-index-tree-toggle"
          aria-expanded={!layout.treeCollapsed}
          aria-controls={layout.treeCollapsed ? undefined : "hub-index-tree"}
          onClick={() => onLayout({ treeCollapsed: !layout.treeCollapsed })}
        >
          <span aria-hidden="true">{layout.treeCollapsed ? "▸" : "▾"}</span>
          {labels.tree}
        </button>
        <nav className="hub-index-crumbs" aria-label={labels.path} data-testid="hub-index-breadcrumb">
          {layout.category ? (
            <>
              <button type="button" onClick={() => onLayout({ category: null, source: null })}>{labels.all}</button>
              <span aria-hidden="true">›</span>
              {layout.source === null ? <span aria-current="location">{layout.category}</span> : (
                <>
                  <button type="button" onClick={() => onLayout({ source: null })}>{layout.category}</button>
                  <span aria-hidden="true">›</span>
                  <span aria-current="location">{sourceLabel(layout.source)}</span>
                </>
              )}
            </>
          ) : <span aria-current="location">{labels.all}</span>}
        </nav>
        <label className="hub-index-inclusion">
          <input
            type="checkbox"
            data-testid="hub-index-include-excluded"
            checked={includeExcluded}
            onChange={(event) => onIncludeExcluded(event.currentTarget.checked)}
          />
          {labels.includeExcluded}
        </label>
      </div>
      {years.size > 0 && (
        <div className="hub-index-date" aria-label={labels.dateFilter} role="group">
          <div className="hub-index-date-line" aria-label={labels.yearFilter} role="group">
            {[...years].map(([value, count]) => (
              <button
                type="button"
                key={value}
                className="service-chip"
                data-testid={`hub-index-year-${value}`}
                aria-pressed={year === value}
                onClick={() => onLayout({ year: value, month: layout.month?.startsWith(value + "-") ? layout.month : null })}
              >
                {labels.year(value)}
                <span className="service-count">{formattedCount(count)}</span>
              </button>
            ))}
          </div>
          <div className="hub-index-date-line hub-index-months" aria-label={labels.monthFilter} role="group">
            <span aria-hidden="true">›</span>
            {months.filter(({ value }) => value.slice(0, 4) === year).map(({ value, count }) => (
              <button
                type="button"
                key={value}
                className="service-chip"
                data-testid={`hub-index-month-${value}`}
                aria-pressed={layout.month === value}
                onClick={() => onLayout({ year, month: layout.month === value ? null : value })}
              >
                {labels.month(Number(value.slice(5)))}
                <span className="service-count">{formattedCount(count)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {(layout.tags.length > 0 || layout.month) && (
        <div className="hub-index-active" role="group" aria-label={labels.activeFilters}>
          {layout.month && (
            <button type="button" className="service-chip" aria-pressed="true" onClick={() => onLayout({ month: null })}>
              {labels.year(layout.month.slice(0, 4))}{labels.month(Number(layout.month.slice(5)))} <span aria-hidden="true">×</span>
            </button>
          )}
          {layout.tags.map((tag) => (
            <button key={tag} type="button" className="service-chip" aria-pressed="true"
              onClick={() => onLayout({ tags: layout.tags.filter((value) => value !== tag) })}>
              {tag} <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
