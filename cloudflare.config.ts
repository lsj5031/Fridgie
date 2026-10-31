import { bindings, defineConfig, exports } from "cf/config";

// Production uses Workers Free resources: static assets and one SQLite DO.
export default defineConfig({
  worker: {
    name: "fridgie",
    entrypoint: "./worker/index.ts",
    compatibilityDate: "2026-10-30",
    workersDev: true,
    domains: ["fridgie.example.com"],
    observability: { enabled: false },
    assets: { notFoundHandling: "single-page-application", runWorkerFirst: ["/api/*"] },
    exports: { Board: exports.durableObject({ storage: "sqlite" }) },
    env: {
      ASSETS: bindings.assets(),
      BOARD: bindings.durableObject({ worker: "fridgie", exportName: "Board" }),
      BOARD_NAME: bindings.text("Fridgie"),
      BOARD_KEY: bindings.secret(),
    },
  },
});
