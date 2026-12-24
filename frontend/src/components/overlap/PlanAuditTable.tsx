import { AlertTriangle, CheckCircle2 } from "../ui/icons";
import React from "react";
import type { components } from "../../api/schema";
import { Money } from "../money/Money";
import { Badge, Card } from "../ui";

type LookThroughResponse = components["schemas"]["LookThroughResponse"];

/** Regular vs Direct Plan Audit. */
export const PlanAuditTable: React.FC<{ data: LookThroughResponse; privacy: boolean }> = ({ data, privacy }) => {
  const feeDragNum = Number(data.estimated_annual_commission_drag || 0);

  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Direct vs Regular Plan Audit</h2>
        {feeDragNum > 0 && (
          <span className="text-sm text-warning font-semibold">
            Estimated 10-yr compounded drag: ~
            <Money value={Math.round(feeDragNum * 14)} privacy={privacy} />
          </span>
        )}
      </div>
      <Card className="overflow-x-auto" tabIndex={0}>
        <table className="cv-ledger-table">
          <thead>
            <tr>
              <th>Plan</th>
              <th>Mutual Fund Scheme</th>
              <th className="num">Market Value</th>
              <th className="num">TER %</th>
              <th className="num">Est. Annual Drag</th>
            </tr>
          </thead>
          <tbody>
            {data.plan_audit.map((p) => (
              <tr key={p.instrument_id}>
                <td>
                  {p.plan_type === "regular" ? (
                    <Badge tone="warning">
                      <AlertTriangle />
                      Regular
                    </Badge>
                  ) : (
                    <Badge tone="gain">
                      <CheckCircle2 />
                      Direct
                    </Badge>
                  )}
                </td>
                <td className="font-semibold">{p.scheme_name}</td>
                <td className="num">
                  <Money value={p.market_value} privacy={privacy} />
                </td>
                <td className="num">{p.ter ? `${p.ter}%` : "—"}</td>
                <td className="num">
                  {p.estimated_annual_drag ? (
                    <span className="text-warning font-semibold">
                      <Money value={p.estimated_annual_drag} privacy={privacy} />
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </section>
  );
};
