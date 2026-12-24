import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

/**
 * Puts src/theme/boot.js in <head> as a plain script that runs before the first paint. The build
 * writes it to /assets under a hashed name, because the server allows only its own script files
 * (no inline scripts) and serves files only from there. The dev server has no such rule, so there
 * it goes inline.
 */
export function themeBoot(): Plugin {
  const source = () => fs.readFileSync(path.resolve(__dirname, "src/theme/boot.js"), "utf8");
  let building = false;
  return {
    name: "chavanni-theme-boot",
    configResolved(config) {
      building = config.command === "build";
    },
    buildStart() {
      if (building) this.emitFile({ type: "asset", name: "theme-boot.js", source: source() });
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        if (!building) return [{ tag: "script", children: source(), injectTo: "head-prepend" }];
        const file = Object.values(ctx.bundle ?? {}).find(
          (f) => f.type === "asset" && f.names.includes("theme-boot.js"),
        );
        if (!file) throw new Error("theme-boot.js is missing from the build");
        return [{ tag: "script", attrs: { src: `/${file.fileName}` }, injectTo: "head-prepend" }];
      },
    },
  };
}
