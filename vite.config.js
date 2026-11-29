import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative base + docs/ output because GitHub Pages serves the docs folder
// from a subpath (https://thbrown.github.io/aoe2-de-random-elo/).
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: { outDir: "docs", emptyOutDir: true },
});
