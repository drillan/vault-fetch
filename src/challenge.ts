import { JSDOM, VirtualConsole } from "jsdom";

// Defined in types.ts so history.ts can use the list without loading jsdom.
import type { ChallengeKind } from "./types.js";

export type { ChallengeKind };

const JS_MIME =
  /^(?:application|text)\/(?:javascript|ecmascript|x-javascript|x-ecmascript|jscript|livescript)$/i;
const CF_OPT_ASSIGNMENT = /^(?:\(function\(\)\s*\{\s*)?window\._cf_chl_opt\s*=/;

function isJavaScript(script: Element): boolean {
  const type = (script.getAttribute("type") ?? "").trim();
  if (type === "" || type.toLowerCase() === "module") return true;
  return JS_MIME.test(type);
}

/**
 * Looks only at title, meta, script and noscript elements of a parsed DOM.
 * A substring search over the raw HTML was rejected: articles quote these
 * markers in text, JSON-LD and serialized script data.
 */
export function detectChallenge(html: string): ChallengeKind | null {
  // Default JSDOM options never run scripts or fetch resources.
  // The default virtual console prints every unparsable style sheet to stderr.
  const dom = new JSDOM(html, { virtualConsole: new VirtualConsole() });
  try {
    const { document } = dom.window;
    const scripts = Array.from(document.querySelectorAll("script"))
      .filter(isJavaScript)
      .map((s) => s.textContent);

    const title = document.querySelector("head title")?.textContent.trim() ?? "";
    if (
      title === "Just a moment..." ||
      title.startsWith("Attention Required! | Cloudflare") ||
      scripts.some((s) => CF_OPT_ASSIGNMENT.test(s.trim()))
    ) {
      return "cloudflare";
    }

    const refreshesToVerify = Array.from(document.querySelectorAll("meta")).some(
      (m) =>
        (m.getAttribute("http-equiv") ?? "").trim().toLowerCase() === "refresh" &&
        (m.getAttribute("content") ?? "").includes("bm-verify="),
    );
    if (refreshesToVerify && scripts.some((s) => s.includes("provider=interstitial"))) {
      return "akamai";
    }

    const needsJs = Array.from(document.querySelectorAll("noscript")).some((n) =>
      n.textContent.includes("requires JavaScript to verify your browser"),
    );
    if (needsJs && scripts.some((s) => s.includes("/__verify"))) {
      return "js-verify";
    }
    return null;
  } finally {
    dom.window.close();
  }
}
