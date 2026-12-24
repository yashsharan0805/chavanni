import { Plus } from "../ui/icons";
import React, { useState } from "react";
import { apiJson } from "../../lib/api";
import { panOptionLabel } from "../../lib/pan";
import { Button, Field, Input, Select, NativeSelect } from "../ui";
import { type NpsPan } from "./npsShared";

export interface NpsAccountFormProps {
  pans: NpsPan[];
  initialPan: string;
  onSaved: (message: string) => Promise<void>;
  onError: (message: string) => void;
}

export const NpsAccountForm: React.FC<NpsAccountFormProps> = ({
  pans,
  initialPan,
  onSaved,
  onError,
}) => {
  const [pan, setPan] = useState(initialPan);
  const [pran, setPran] = useState("");
  const [tier, setTier] = useState("I");
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await apiJson("/api/nps/accounts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pan, pran, tier }),
          });
          setPran("");
          await onSaved("NPS account saved. A PRAN has one account per tier.");
        } catch (err) {
          onError(err instanceof Error ? err.message : "Could not add NPS account");
        } finally {
          setBusy(false);
        }
      }}
      className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end"
    >
      <Field label="Owner PAN">
        <NativeSelect required value={pan} onChange={(e) => setPan(e.target.value)}>
          <option value="">Select PAN…</option>
          {pans.map((p) => (
            <option key={p.pan_id} value={p.pan}>
              {panOptionLabel(p)}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="PRAN (12 characters)">
        <Input
          required
          mono
          value={pran}
          onChange={(e) => setPran(e.target.value.toUpperCase())}
          placeholder="12-digit PRAN"
          autoComplete="off"
        />
      </Field>
      <Field label="Tier">
        <Select
          label="Tier"
          value={tier}
          onValueChange={setTier}
          options={[
            { value: "I", label: "Tier I (locked)" },
            { value: "II", label: "Tier II" },
          ]}
        />
      </Field>
      <Button type="submit" variant="secondary" icon={<Plus />} disabled={busy}>
        Save NPS account
      </Button>
    </form>
  );
};
