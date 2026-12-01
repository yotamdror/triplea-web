import { defineConfig } from "vite";

export default defineConfig({
  base: "./", // works under any sub-path, e.g. GitHub Pages /triplea-web/
  build: { target: "es2022" },
  test: { environment: "node" },
});
