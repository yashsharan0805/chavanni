import { describe, expect, it } from "vitest";
import { sourceKindLabel } from "./sourceLabels";

describe("sourceKindLabel", () => {
  it("maps CAS source kinds to plain-language labels", () => {
    expect(sourceKindLabel("cas_cams")).toBe("CAMS mutual fund statement");
    expect(sourceKindLabel("cas_kfintech")).toBe("KFintech mutual fund statement");
    expect(sourceKindLabel("cas_mfcentral")).toBe("MFCentral mutual fund statement");
    expect(sourceKindLabel("cas_nsdl")).toBe("NSDL demat statement");
    expect(sourceKindLabel("cas_cdsl")).toBe("CDSL demat statement");
  });
});
