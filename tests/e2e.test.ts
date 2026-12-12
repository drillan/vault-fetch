import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

describe("E2E: vault-fetch fetch --dry-run", () => {
  it("fetches a page and outputs Markdown with frontmatter", () => {
    // The CLI records every fetch below HOME, so the real home must stay untouched.
    const home = mkdtempSync(join(tmpdir(), "vault-fetch-e2e-"));
    try {
      const output = execSync(
        "node dist/cli.js fetch https://example.com --dry-run --dest /tmp",
        {
          encoding: "utf-8",
          timeout: 60_000,
          env: {
            PATH: process.env.PATH ?? "",
            HOME: home,
            CLOAKBROWSER_CACHE_DIR: join(homedir(), ".cloakbrowser"),
          },
        },
      );

      // Frontmatter structure
      expect(output).toMatch(/^---\n/);
      expect(output).toContain("title:");
      expect(output).toContain("source:");
      expect(output).toContain("created:");
      expect(output).toContain("tags:");
      expect(output).toContain("clippings");

      // Markdown content
      expect(output).toContain("Example Domain");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
});
