import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
const boardName = process.env.VITE_BOARD_NAME || "Fridgie";
const boardId = process.env.VITE_BOARD_ID || boardName;
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
export default defineConfig({
  plugins: [solid(), {
    name: "fridgie-deployment-identity",
    transformIndexHtml: (html) => html.replace("<title>Fridgie</title>", `<title>${escape(boardName)}</title>`),
    async writeBundle(options, bundle) {
      const directory = path.resolve(options.dir || "dist");
      await writeFile(path.join(directory, "shell-assets.json"), JSON.stringify(Object.keys(bundle).filter((file) => file.startsWith("assets/")).map((file) => `/${file}`)));
      const manifest = JSON.parse(await readFile(new URL("./public/manifest.webmanifest", import.meta.url), "utf8"));
      manifest.name = boardName; manifest.short_name = boardName; manifest.id = `/?board=${encodeURIComponent(boardId)}`;
      const palette = ["#2545d8", "#437054", "#923f32", "#674297", "#225b68"];
      const color = palette[createHash("sha256").update(boardId).digest()[0] % palette.length];
      let icon = await readFile(new URL("./public/icon.svg", import.meta.url), "utf8");
      icon = icon.replaceAll("#2545d8", color).replace("</svg>", `<text x="96" y="176" font-size="12" font-family="sans-serif" text-anchor="middle" fill="${color}">${escape(boardName.slice(0, 2).toUpperCase())}</text></svg>`);
      await writeFile(path.join(directory, "manifest.webmanifest"), JSON.stringify(manifest, null, 2));
      await writeFile(path.join(directory, "icon.svg"), icon);
    },
  }],
  server: { host: "127.0.0.1", proxy: { "/api": { target: "http://127.0.0.1:8787", ws: true } } },
});
