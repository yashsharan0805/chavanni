import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

/** Puts the licences of the work we copied in with the built files, so every package carries them. */
export function thirdPartyNotices(): Plugin {
  const fileName = "THIRD_PARTY_NOTICES.md";
  return {
    name: "chavanni-third-party-notices",
    apply: "build",
    generateBundle() {
      const source = fs.readFileSync(path.resolve(__dirname, "..", fileName), "utf8");
      this.emitFile({ type: "asset", fileName, source });
    },
  };
}
