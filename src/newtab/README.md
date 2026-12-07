If Antigravity Browser Extension also overrides the new-tab page, Chrome may ask whether to keep the change.

## Icon state colors (v0.19)

Buttons that use `data-state` take their color from these `:root` tokens. Tests assert the attribute and the token name, not the computed hex.

| State | `data-state` | Token | Meaning |
|---|---|---|---|
| Idle | `idle` | `--icon-idle` (`var(--text-sub)`) | Default stroke/text |
| Hover / focus-visible | (no extra attr) | `--icon-hover` + `--hover` background | Pointer or keyboard focus |
| On | `on` | `--icon-on` (`var(--accent)`) + `--accent-soft` background | Pinned, later, scope mismatch |
| Disabled | `disabled` | `--icon-disabled` (`var(--text-faint)`) | Zero targets or busy |
| Close-action hover | class `icon-danger` | `--icon-danger-hover` (`var(--warn)`) + `--warn-soft` | Close duplicates, close all, row ×, group close |

`--warn` is `var(--svc-study)`, not the PDF red, so close-hover does not collide with the PDF kind color.

## Recent-row activity (v0.21)

Rows in the 「最近」 band show when the page was last opened and how many times, at rest, in a `.row-meta` span placed before the action buttons: `<time dateTime="…">今日 14:20</time> · 5回`. The stamp comes from `formatSeenStamp` / `rowMeta` in `strings.ts` (local time): today and yesterday are named, older days print `M/D HH:MM`, and the year is added only when it differs from now.

Hover or `focus-within` swaps the slot: the stamp hides and the action buttons appear (Gmail-style), so titles keep their width in the four-column layout. Buttons that are "on" (pinned, later) stay visible next to the stamp. The 「いま開いてる」 and 「あとで」 bands and close-set rows get no stamp. The row's `aria-label` carries the same stamp and count, and the hover preview card still repeats them.
