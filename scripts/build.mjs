import { build } from "esbuild"
import "./icon.mjs"
import "./build-core.mjs"
import "./build-snap.mjs"
import { build as vite } from "vite"
import tailwind from "@tailwindcss/vite"
await build({
  entryPoints: ["src/main/main.ts", "src/main/preload.ts"],
  bundle: true,
  platform: "node",
  target: "node22",
  external: ["electron"],
  format: "cjs",
  outdir: "out",
  outExtension: { ".js": ".cjs" }
})
await vite({
  root: "src/ui",
  base: "./",
  plugins: [tailwind()],
  build: {
    outDir: "../../out/ui",
    emptyOutDir: true,
    target: "chrome130",
    chunkSizeWarningLimit: 5500,
    reportCompressedSize: false
  },
  worker: { format: "es" }
})
