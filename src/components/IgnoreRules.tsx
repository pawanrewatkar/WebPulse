"use client";

import { useEffect, useState } from "react";
import type { IgnoreRule } from "@core/types";
import { fmtDate } from "@/lib/format";
import PaginatedTable from "./Paginated";
import { Section } from "./ui";

/** Lists "always ignore" rules created from the review screen; each can be removed. */
export default function IgnoreRules({ websiteId }: { websiteId: number }) {
  const [rules, setRules] = useState<IgnoreRule[] | null>(null);
  // A failed request (e.g. while the server restarts) just leaves the list hidden instead of crashing the page.
  const load = () =>
    fetch(`/api/websites/${websiteId}/ignore-rules`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.rules && setRules(d.rules))
      .catch(() => {});
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [websiteId]);
  if (!rules?.length) return null;
  return (
    <Section title={`“Always ignore” rules (${rules.length})`} subtitle="Changes you chose to ignore in every future comparison – remove a rule to see them again" color="rose">
      <PaginatedTable
        bare
        label="rules"
        headers={["Ignored change", "Created", ""]}
        rows={rules.map((r) => ({
          key: r.id,
          cells: (
            <>
              <td className="text-gray-700">{r.description ?? r.fingerprint}</td>
              <td className="whitespace-nowrap text-gray-500">{fmtDate(r.createdAt)}</td>
              <td className="text-right">
                <button className="btn py-0.5 text-xs" onClick={async () => { await fetch(`/api/websites/${websiteId}/ignore-rules?ruleId=${r.id}`, { method: "DELETE" }); load(); }}>Remove</button>
              </td>
            </>
          ),
        }))}
      />
    </Section>
  );
}
