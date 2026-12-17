"use client";
/* Categories (part groups): every group's last twelve months, one click from the part, brand and customer behind it. */
import Link from "next/link";
import { AsOfChip, Card, DataTable, RequirePermission, Skeleton, Money, Units } from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";

interface Row { group: string; parts: number; units: number; value: number; link: { href: string } }

export default function CategoriesPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency } = useAccess();
  const { data, loading } = useSx<{ rows: Row[]; asOf: string }>("categories/list");
  return (
    <PageShell title="Categories" section="Stock"
      explain="Every part group, with what it sold in the last twelve months. Open one to see its brands, its best parts and who buys it."
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}>
      <Card padding="none">
        {loading && !data ? <Skeleton className="h-64" /> : (
          <DataTable caption="Part groups" className="border-0 shadow-none"
            columns={[
              { key: "group", header: "Category", priority: 0, sortable: true, sortValue: (r: Row) => r.group,
                render: (r: Row) => <Link className="font-medium text-brand hover:underline" href={r.link.href}>{r.group}</Link> },
              { key: "parts", header: "Parts", priority: 2, numeric: true, sortable: true, sortValue: (r: Row) => r.parts, render: (r: Row) => r.parts },
              { key: "units", header: "Units, 12 months", priority: 1, numeric: true, sortable: true, sortValue: (r: Row) => r.units, render: (r: Row) => <Units value={r.units} /> },
              { key: "value", header: "Sales, 12 months", priority: 1, numeric: true, sortable: true, sortValue: (r: Row) => r.value, render: (r: Row) => <Money value={r.value} currency={currency} compact /> },
            ]}
            rows={data?.rows ?? []} rowKey={(r: Row) => r.group} pageSize={25}
            empty={{ title: "No categories yet" }} />
        )}
      </Card>
    </PageShell>
  );
}
