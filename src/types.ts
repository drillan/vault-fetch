import type { EngineName } from "./engines/types.js";

export const RESERVED_FRONTMATTER_KEYS = [
  "title",
  "source",
  "author",
  "published",
  "created",
  "description",
  "tags",
] as const;

export interface Metadata {
  title: string;
  source: string;
  author: string[];
  published: string | null;
  created: string;
  description: string | null;
}

export interface HtmlFetchResult {
  kind: "html";
  html: string;
  fullHtml: string;
  url: string;
  finalUrl: string;
}

export interface PdfFetchResult {
  kind: "pdf";
  pdfBuffer: Buffer;
  url: string;
  finalUrl: string;
}

export type FetchResult = HtmlFetchResult | PdfFetchResult;

export const CHALLENGE_KINDS = ["cloudflare", "akamai", "js-verify"] as const;
export type ChallengeKind = (typeof CHALLENGE_KINDS)[number];

export const WAIT_UNTIL_OPTIONS = ["load", "domcontentloaded", "networkidle"] as const;
export type WaitUntilOption = (typeof WAIT_UNTIL_OPTIONS)[number];

export interface ResolvedConfig {
  engine: EngineName;
  dest: string;
  tags: string[];
  timeout: number;
  waitUntil: WaitUntilOption;
  headed: boolean;
  selector: string | null;
  title: string | null;
  noSession: boolean;
  dryRun: boolean;
  blockImages: boolean;
  blockFonts: boolean;
  blockMedia: boolean;
  raw: boolean;
  proxy: string | null;
  fields: Record<string, unknown>;
}
