# UI kit

Everything a page renders comes from [`components/sx/`](../components/sx).
Pages compose; they do not style. If a page reaches for a raw `<table>` or a
colour literal, that is the bug.

Import from the barrel:

```tsx
import { Card, DataTable, Stat, NeedsData, SxLineChart } from "@/components/sx";
```

`/dashboard/_ui-kit` renders every one of them with live props. It is the
fastest way to see what exists, and it is `notFound()` in production.

## The files

| File | What is in it |
|---|---|
| `primitives.tsx` | `Card`, `Section`, `PageHeader`, `PanelHead`, `Stat`, `Badge`, `StatusPill`, `SeverityDot`, `Num`, `Money`, `Pct`, `Units`, `Weeks`, `AsOfChip`, `HelpTip`, `KeyValueList` |
| `controls.tsx` | `Button`, `Field`, `NumberField`, `SearchBox`, `Toggle`, `Segmented`, `Tabs`, `FilterBar`, `ColorField`, `SecretField`, `CopyButton`, `Stepper` |
| `table.tsx` | `DataTable` — sorting, paging, sticky header, row links, column alignment, the horizontal scroller |
| `charts.tsx` | `SxLineChart`, `SxBarChart`, `SxAreaChart`, `SxDonut`, `Sparkline`, `ChartCard`, `ChartFrame`, `ChartLegend`, `SxTooltip` |
| `states.tsx` | `NeedsData`, `EmptyState`, `ErrorState`, `Skeleton`, `SkeletonLines`, `SkeletonTable`, `ProgressBar`, `Timeline` |
| `overlays.tsx` | `Modal`, `Drawer`, `ConfirmDialog`, `ConfirmTextDialog`, `ToastHost` |
| `files.tsx` | `FileDropzone` |
| — | `IfPermission`, `RequirePermission` — render-time permission gates |

## Four rules the kit enforces

**1. A number that is not known shows as "—", not as zero.**
`Num`, `Money`, `Pct`, `Units` and `Weeks` all take `number | null`. Given
`null` they render an em dash with a tooltip carrying the reason the server
sent. There is no code path that turns an unknown into a `0`.

**2. A panel that cannot be built says what is missing.**
`NeedsData` takes the server's `{ available: false, reason }` and renders the
reason plus, where there is one, the thing to do about it — "No supplier lead
times have been loaded. Import them on the Suppliers page." An empty chart that
looks like a real chart with no bars is worse than no chart.

**3. Permission is a server fact, shown twice.**
The server has already removed what the reader may not see. `IfPermission`
exists so the page does not render a button for an action the server will
refuse — it is courtesy, not security. Nothing in the kit hides a value that
arrived in the payload.

**4. Overlays are the platform's.**
`Modal`, `Drawer` and `ConfirmDialog` are `<dialog>`; `ToastHost` uses
`popover`. Focus trapping, Escape, the top layer and the backdrop are the
browser's job, done correctly, for free. There is no focus-trap dependency.

## DataTable

The one component worth knowing well, because most pages are a table.

```tsx
<DataTable
  rows={rows}
  total={total}
  columns={[
    { key: "partNo",  label: "Part",     link: (r) => `/dashboard/parts?part=${r.partNo}` },
    { key: "onHand",  label: "On hand",  align: "right", render: (r) => <Units n={r.onHand} /> },
    { key: "status",  label: "Status",   render: (r) => <StatusPill tone={r.tone}>{r.status}</StatusPill> },
  ]}
  sort={sort} onSort={setSort}
  page={page} onPage={setPage}
  empty="No parts match these filters."
/>
```

- Sorting and paging are server-side. `rows` is one page; `total` is the real
  count. The footer says "1–25 of 1,284", never "25 results".
- Numeric columns get `.sx-tabular` so digits line up down the column.
- The table sits inside `.sx-scroll-x`, which is why no dashboard page scrolls
  sideways at 390px even though several tables are wider than a phone.

## Charts

Recharts, wrapped so no page configures one directly. Every wrapper:

- takes series colours from `--chart-1 … --chart-8` in order, never a literal;
- renders a text alternative — a caption naming the trend and the end values —
  so the chart is not the only way to get the information;
- drops a point rather than drawing through a gap when a month is unknown.

`ChartFrame` handles the loading and empty cases, so a chart's three states all
occupy the same space and the page does not jump as data arrives.

## Writing a page

```tsx
import { useSx } from "@/lib/sx/hooks";

const { data, error, loading } = useSx("stock/overview");

if (loading) return <SkeletonTable rows={8} />;
if (error)   return <ErrorState error={error} />;
if (!data.available) return <NeedsData reason={data.reason} />;
```

That is the whole shape. The page does not decide what a reader may see, does
not format a number itself, and does not invent a zero.
