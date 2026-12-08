"use client";
/**
 * §3.4 — every component in every state, at 390 px and at 1440 px.
 * Development only; it 404s in production.
 */
import * as React from "react";
import { notFound } from "next/navigation";
import { Boxes, Gauge, Ship } from "lucide-react";
import {
  AsOfChip, Badge, Button, Card, ChartCard, ConfirmDialog, ConfirmTextDialog, CopyButton,
  DataTable, Drawer, EmptyState, ErrorState, FileDropzone, HelpTip, KeyValueList, KeyValueRow,
  Modal, Money, NeedsData, Num, NumberField, PageHeader, Pct, ProgressBar, ReorderList,
  SearchBox, Section, Segmented, SelectField, SeverityDot, Skeleton, SkeletonLines, Sparkline,
  Stat, StatusPill, Stepper, SxAreaChart, SxBarChart, SxDonut, SxLineChart, Tabs, TextField,
  Timeline, Toggle, Units, Weeks, buttonClass, chartSummary, tableFromSeries,
} from "@/components/sx";
import { SxError } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";

const MONTHS = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
const SERIES = MONTHS.map((month, i) => ({
  month,
  a: [120, 160, null, 210, 190, 240][i],
  b: [80, 95, 110, null, 140, 130][i],
}));

export default function UiKitPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <Inner />;
}

function Inner() {
  const [drawer, setDrawer] = React.useState(false);
  const [modal, setModal] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [confirmText, setConfirmText] = React.useState(false);
  const [toggle, setToggle] = React.useState(true);
  const [seg, setSeg] = React.useState("a");
  const [num, setNum] = React.useState<number | null>(12.5);
  const [order, setOrder] = React.useState(["Sea", "Air", "Road"]);

  const err = new SxError("unavailable", 503, "We could not reach the figures for this panel. Try again in a moment.");

  const rows = [
    { id: 1, part: "FL-01042", status: "ok", units: 240, weeks: 6.2, value: 18400 },
    { id: 2, part: "BR-02211", status: "low", units: 12, weeks: 1.4, value: 4200 },
    { id: 3, part: "EL-03388", status: "out", units: 0, weeks: 0, value: 0 },
    { id: 4, part: "CO-04120", status: "unknown", units: null, weeks: null, value: null },
  ];

  return (
    <>
      <PageHeader
        title="The UI kit"
        subtitle="Every component, in every state. Development only."
        meta={<AsOfChip asOf="2026-12-07" source="erp" />}
        actions={<><Button>Secondary</Button><Button variant="primary">Primary</Button></>}
        help={<HelpTip>This page exists so a component can be checked in isolation, at 390 px and at 1440 px, before it reaches a real page.</HelpTip>}
      />

      <Section title="Buttons" description="One primary per screen. Every size is at least 44 px tall on a phone." className="mb-6">
        <Card>
          <div className="flex flex-wrap items-center gap-2">
            {(["primary", "secondary", "ghost", "danger"] as const).map((v) => (
              <React.Fragment key={v}>
                <Button variant={v} size="sm">{v} sm</Button>
                <Button variant={v} size="md">{v} md</Button>
                <Button variant={v} size="lg">{v} lg</Button>
              </React.Fragment>
            ))}
            <Button variant="primary" loading>Loading</Button>
            <Button disabled>Disabled</Button>
            <Button icon={Boxes}>With an icon</Button>
            <span className={buttonClass("secondary", "md")}>buttonClass() on a span</span>
          </div>
        </Card>
      </Section>

      <Section title="Figures" description="Every one renders an em dash with a reason when the value is unknown." className="mb-6">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="A plain figure" value={<Units value={12345} />} asOf="2026-12-07" source="erp" />
          <Stat label="With a trend" value={<Money value={151300} currency="AED" compact />}
            delta={{ pct: 0.055, vs: "vs last month" }} deltaGood="up" icon={Gauge}
            sparkline={<Sparkline points={[3, 5, 4, 7, 6, 9]} label="Trend" width={120} />} />
          <Stat label="Unknown" value={null} reason="This location's balance is not tracked in the ERP." />
          <Stat label="Loading" value={null} loading />
          <Stat label="A hero tile" hero value={<Pct value={78.9} alreadyPercent decimals={1} />}
            help="Hero tiles sit on the gold wash and re-scope their inks so everything stays readable."
            href="/dashboard" />
          <Card title="Formatters">
            <KeyValueList>
              <KeyValueRow label="Money" mono><Money value={1234.5} currency="AED" /></KeyValueRow>
              <KeyValueRow label="Money, unknown" mono><Money value={null} /></KeyValueRow>
              <KeyValueRow label="Units" mono><Units value={98765} compact /></KeyValueRow>
              <KeyValueRow label="Weeks" mono><Weeks value={3.2} /></KeyValueRow>
              <KeyValueRow label="Weeks, over a year" mono><Weeks value={99} /></KeyValueRow>
              <KeyValueRow label="Percent" mono><Pct value={0.873} /></KeyValueRow>
              <KeyValueRow label="Number, unknown" mono><Num value={null} /></KeyValueRow>
            </KeyValueList>
          </Card>
        </div>
      </Section>

      <Section title="Status" description="Always a word, an icon and a colour. Severity also varies by shape." className="mb-6">
        <Card>
          <div className="mb-3 flex flex-wrap gap-2">
            {["out", "critical", "low", "ok", "over", "unknown", "negative"].map((s) => (
              <StatusPill key={s} kind="stock" status={s} help />
            ))}
          </div>
          <div className="mb-3 flex flex-wrap gap-2">
            {["current", "superseded", "obsolete", "nla", "upcoming"].map((s) => (
              <StatusPill key={s} kind="supersession" status={s} />
            ))}
          </div>
          <div className="mb-3 flex flex-wrap gap-2">
            <Badge tone="good">Good</Badge><Badge tone="warn">Warn</Badge>
            <Badge tone="bad">Bad</Badge><Badge tone="info">Info</Badge><Badge>Neutral</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            {["critical", "high", "medium", "low"].map((s) => (
              <span key={s} className="flex items-center gap-1.5 text-[13px]">
                <SeverityDot severity={s} />{s}
              </span>
            ))}
          </div>
        </Card>
      </Section>

      <Section title="As-of chips" description="Fresh, getting old, out of date, and never." className="mb-6">
        <Card>
          <div className="flex flex-wrap gap-2">
            <AsOfChip asOf="2026-12-07" source="erp" cadence="daily" />
            <AsOfChip asOf="2026-12-02" source="erp" cadence="daily" />
            <AsOfChip asOf="2026-10-01" source="erp" cadence="daily" />
            <AsOfChip asOf={null} source="crm" />
            <AsOfChip asOf="2026-11-01" source="file" cadence="file" />
          </div>
        </Card>
      </Section>

      <Section title="Controls" className="mb-6">
        <div className="grid gap-4 xl:grid-cols-2">
          <Card title="Fields">
            <div className="flex flex-col gap-3">
              <TextField label="A text field" hint="With a hint under it." defaultValue="Some text" />
              <TextField label="With an error" error="That is not an email address." defaultValue="not-an-email" />
              <SelectField label="A select" options={[{ value: "a", label: "Option A" }, { value: "b", label: "Option B" }]} />
              <NumberField label="A number" value={num} onChange={setNum} unit="kg"
                hint="Accepts 1.5 and 1,5, keeps 1. as you typed it, and arrow keys step." />
              <NumberField label="Empty means unknown" value={null} onChange={() => {}} unit="units"
                hint="An empty number field is null, never zero." />
              <Toggle label="A toggle" description="The state is written as On or Off, not only shown."
                checked={toggle} onChange={setToggle} />
              <SearchBox onSearch={() => {}} placeholder="A search box" />
            </div>
          </Card>

          <Card title="Other controls">
            <div className="flex flex-col gap-4">
              <Segmented ariaLabel="An example" value={seg} onChange={setSeg}
                options={[{ value: "a", label: "First", count: 3 }, { value: "b", label: "Second" }, { value: "c", label: "Third" }]} />
              <CopyButton value="Something to copy" />
              <div>
                <p className="mb-1.5 text-[12px] font-semibold">A reorder list</p>
                <ReorderList items={order} getKey={(x) => x} label="Shipping modes"
                  render={(x) => <span className="text-[13px]">{x}</span>}
                  onMove={(from, to) => setOrder((s) => {
                    const n = [...s];
                    const [m] = n.splice(from, 1);
                    n.splice(to, 0, m);
                    return n;
                  })} />
              </div>
              <Stepper steps={[{ key: "1", label: "Choose" }, { key: "2", label: "Check" }, { key: "3", label: "Import" }]} current={1} />
            </div>
          </Card>
        </div>
      </Section>

      <Section title="States" description="Loading, empty, needs-data and error." className="mb-6">
        <div className="grid gap-4 xl:grid-cols-2">
          <Card title="Loading"><SkeletonLines lines={4} /><Skeleton className="mt-3 h-24 rounded-lg" /></Card>
          <Card title="Empty"><EmptyState title="No part matches"
            description="Try a shorter search, or clear the filters."
            action={<Button variant="primary">Clear the filters</Button>} /></Card>
          <Card title="Needs data"><NeedsData reason="Fewer than two comparable branches, so this cannot be measured." /></Card>
          <Card title="Error"><ErrorState message={err} onRetry={() => toast.info("Retried")} /></Card>
        </div>
      </Section>

      <Section title="Tables" description="A real table on a desktop; one card per row on a phone." className="mb-6">
        <DataTable
          caption="Example rows"
          columns={[
            { key: "part", header: "Part", priority: 0, sortable: true, sortValue: (r) => r.part, render: (r) => r.part },
            { key: "status", header: "Availability", priority: 1, render: (r) => <StatusPill kind="stock" status={r.status} /> },
            { key: "units", header: "Units", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.units,
              render: (r) => <Units value={r.units} /> },
            { key: "weeks", header: "Weeks left", priority: 3, numeric: true, render: (r) => <Weeks value={r.weeks} /> },
            { key: "value", header: "Value", numeric: true, render: (r) => <Money value={r.value} currency="AED" /> },
          ]}
          rows={rows} rowKey={(r) => r.id} pageSize={10}
        />
        <div className="mt-4 grid gap-4 xl:grid-cols-2">
          <Card title="Loading" padding="none"><DataTable caption="Loading" columns={[{ key: "a", header: "A", render: () => null }]} rowKey={() => "x"} loading className="border-0 shadow-none" /></Card>
          <Card title="Empty" padding="none"><DataTable caption="Empty" columns={[{ key: "a", header: "A", render: () => null }]} rows={[]} rowKey={() => "x"} className="border-0 shadow-none" empty={{ title: "Nothing here", description: "And here is what to do about it." }} /></Card>
        </div>
      </Section>

      <Section title="Charts" description="A legend for two or more series, gaps at missing data, and a Show as table toggle." className="mb-6">
        <div className="grid gap-4 xl:grid-cols-2">
          <ChartCard title="A line chart" subtitle="Note the gaps where data is missing"
            asOf="2026-12-07" source="erp"
            legend={[{ key: "a", label: "Counter sales" }, { key: "b", label: "Trade sales" }]}
            summary={chartSummary(SERIES, "month", [{ key: "a", label: "Counter sales" }, { key: "b", label: "Trade sales" }])}
            table={tableFromSeries(SERIES, "month", [{ key: "a", label: "Counter sales" }, { key: "b", label: "Trade sales" }])}>
            <SxLineChart data={SERIES} xKey="month" series={[{ key: "a", label: "Counter sales" }, { key: "b", label: "Trade sales" }]} />
          </ChartCard>

          <ChartCard title="A bar chart" asOf="2026-12-07" source="erp" legendKind="swatch"
            legend={[{ key: "a", label: "Received" }, { key: "b", label: "Sold" }]}
            summary={chartSummary(SERIES, "month", [{ key: "a", label: "Received" }, { key: "b", label: "Sold" }])}
            table={tableFromSeries(SERIES, "month", [{ key: "a", label: "Received" }, { key: "b", label: "Sold" }])}>
            <SxBarChart data={SERIES} xKey="month" series={[{ key: "a", label: "Received" }, { key: "b", label: "Sold" }]} />
          </ChartCard>

          <ChartCard title="An area chart" asOf="2026-12-07" source="erp"
            legend={[{ key: "a", label: "Units" }]}
            summary={chartSummary(SERIES, "month", [{ key: "a", label: "Units" }])}>
            <SxAreaChart data={SERIES} xKey="month" series={[{ key: "a", label: "Units" }]} />
          </ChartCard>

          <ChartCard title="A donut" asOf="2026-12-07" source="erp" height={240} legendKind="swatch"
            legend={[0, 1, 2, 3].map((i) => ({ key: String(i), label: ["Dubai", "Abu Dhabi", "Sharjah", "Al Ain"][i], slot: i }))}
            summary="Units by region. North 400, Central 300, East 300, West 200.">
            <SxDonut height={240} data={[
              { name: "Dubai", value: 400, slot: 0 }, { name: "Abu Dhabi", value: 300, slot: 1 },
              { name: "Sharjah", value: 300, slot: 2 }, { name: "Al Ain", value: 200, slot: 3 },
            ]} />
          </ChartCard>

          <ChartCard title="A chart with an error" asOf={null} source="erp" error={err} onRetry={() => {}} />
          <ChartCard title="A chart with nothing in it" asOf="2026-12-07" source="erp"
            empty={{ title: "No demand on record", description: "Nothing has sold anywhere over the window." }} />
        </div>
      </Section>

      <Section title="Lists and progress" className="mb-6">
        <div className="grid gap-4 xl:grid-cols-2">
          <Card title="Progress bars">
            <div className="flex flex-col gap-3">
              <ProgressBar label="Good" value={95} max={100} valueLabel="95%" tone="good" />
              <ProgressBar label="Warn" value={82} max={100} valueLabel="82%" tone="warn" />
              <ProgressBar label="Bad" value={41} max={100} valueLabel="41%" tone="bad" />
              <ProgressBar label="Unknown" value={null} max={100} tone="info" />
            </div>
          </Card>
          <Card title="A timeline">
            <Timeline events={[
              { id: 1, at: "2 days ago", title: "Order placed", actor: "Demo Buyer" },
              { id: 2, at: "yesterday", title: "In production", tone: "info" },
              { id: 3, at: "just now", title: "Received", tone: "good" },
            ]} />
          </Card>
        </div>
      </Section>

      <Section title="Overlays" className="mb-6">
        <Card>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setDrawer(true)}>Open a drawer</Button>
            <Button onClick={() => setModal(true)}>Open a modal</Button>
            <Button onClick={() => setConfirm(true)}>Confirm something</Button>
            <Button variant="danger" onClick={() => setConfirmText(true)}>Confirm by typing</Button>
            <Button onClick={() => toast.success("That worked")}>A success toast</Button>
            <Button onClick={() => toast.error("That did not work")}>An error toast</Button>
            <Button onClick={() => toast.info("Something happened", { action: { label: "Undo", onClick: () => toast.success("Undone") } })}>
              A toast with an action
            </Button>
          </div>
        </Card>
      </Section>

      <Section title="Files" className="mb-6">
        <Card><FileDropzone onFile={(f) => toast.success(`Chose ${f.name}`)} /></Card>
      </Section>

      <Section title="Tabs" className="mb-10">
        <Tabs ariaLabel="Example tabs" param="kittab" tabs={[
          { key: "one", label: "First", count: 12 },
          { key: "two", label: "Second", icon: Ship },
          { key: "three", label: "Third" },
        ]}>
          {(active) => <Card><p className="text-[13px]">The active tab is <strong>{active}</strong>, and it lives in the URL.</p></Card>}
        </Tabs>
      </Section>

      <Drawer open={drawer} onClose={() => setDrawer(false)} title="A drawer"
        description="A right panel on a desktop, a bottom sheet on a phone."
        footer={<><Button onClick={() => setDrawer(false)}>Cancel</Button><Button variant="primary">Save</Button></>}>
        <p className="text-[13px]">Native dialog, so Escape closes it, focus is trapped, and the page behind is inert.</p>
      </Drawer>

      <Modal open={modal} onClose={() => setModal(false)} title="A modal"
        description="For short decisions and small forms only."
        footer={<><Button onClick={() => setModal(false)}>Cancel</Button><Button variant="primary">Do it</Button></>}>
        <p className="text-[13px]">Anything longer belongs in a drawer.</p>
      </Modal>

      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)}
        title="Approve this order" confirmLabel="Approve the order"
        message="The button names the action, shows a spinner while it runs, and shows a failure inside the dialog."
        onConfirm={async () => { await new Promise((r) => setTimeout(r, 700)); toast.success("Approved"); }} />

      <ConfirmTextDialog open={confirmText} onClose={() => setConfirmText(false)}
        title="Delete the customer" confirmLabel="Delete the customer" word="DELETE"
        message="For the genuinely destructive, the button stays disabled until the word is typed."
        onConfirm={async () => { toast.success("Deleted"); }} />
    </>
  );
}
