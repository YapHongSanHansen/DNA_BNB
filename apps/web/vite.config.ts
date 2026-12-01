import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const sdkSrc = fileURLToPath(new URL("../../packages/sdk/src/index.ts", import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

// @dna/sdk ships TypeScript source and imports contracts/deployments/97.json with an
// import attribute. Alias it to source so Vite transpiles it like app code, keep it out of
// dependency pre-bundling, and allow the dev server to read files from the repo root.
export default defineConfig({
  plugins: [react()],
  // Read the shared repo-root .env. Only VITE_-prefixed variables reach the bundle, so the
  // keeper/deployer keys in that file are never exposed to the browser.
  envDir: repoRoot,
  resolve: {
    alias: { "@dna/sdk": sdkSrc },
  },
  optimizeDeps: {
    exclude: ["@dna/sdk"],
    include: ["viem", "viem/chains", "react", "react-dom", "react-router-dom"],
  },
  server: {
    port: 5173,
    fs: { allow: [repoRoot] },
  },
  preview: { port: 4173 },
  build: {
    target: "es2022",
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom", "react-router-dom"],
          viem: ["viem"],
        },
      },
    },
  },
});
