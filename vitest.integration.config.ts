import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/integration/**/*.integration.ts"],
    // Moli is found by its parent pid, which in a worker thread would be shared by every file.
    pool: "forks",
  },
});
