import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    setupFiles: ["./tests/setup.ts"],
    testTimeout: 15_000,
    fileParallelism: false, // tests share one database
  },
});
