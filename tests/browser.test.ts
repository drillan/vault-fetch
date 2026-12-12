import { describe, expect, it } from "vitest";
import { toContextProxy } from "../src/browser.js";

describe("toContextProxy", () => {
  it("splits credentials out of the server URL", () => {
    expect(toContextProxy("http://user:secret@proxy.example:8080")).toEqual({
      server: "http://proxy.example:8080",
      username: "user",
      password: "secret",
    });
  });

  it("decodes percent-encoded credentials", () => {
    expect(toContextProxy("http://us%40er:p%3Ass@proxy.example:8080")).toEqual({
      server: "http://proxy.example:8080",
      username: "us@er",
      password: "p:ss",
    });
  });

  it("returns only the server when the URL has no credentials", () => {
    expect(toContextProxy("https://proxy.example:3128")).toEqual({
      server: "https://proxy.example:3128",
    });
  });
});

