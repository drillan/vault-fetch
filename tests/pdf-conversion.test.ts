import { describe, it, expect } from "vitest";
import { convertPdfToMarkdown } from "../src/pdf-converter.js";

// Not mocked, unlike pdf-converter.test.ts: pdf2md and the unpdf version
// installed with it can each change so that they no longer work together.
function buildPdf(lines: { font: "F1" | "F2"; y: number; text: string }[]): Buffer {
  const content = lines
    .map(({ font, y, text }) => `BT /${font} 12 Tf 40 ${String(y)} Td (${text}) Tj ET`)
    .join("\n");
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R" +
      "/Resources<</Font<</F1 5 0 R/F2 6 0 R>>>>>>",
    `<</Length ${String(content.length)}>>stream\n${content}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold>>",
    "<</Title(Quarterly Report)/Author(Jane Doe)/CreationDate(D:20250601120000)>>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${String(index + 1)} 0 obj${body}endobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const entries = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`);
  pdf +=
    `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n${entries.join("")}` +
    `trailer<</Size ${String(objects.length + 1)}/Root 1 0 R/Info 7 0 R>>\n` +
    `startxref\n${String(xref)}\n%%EOF`;
  return Buffer.from(pdf, "latin1");
}

describe("convertPdfToMarkdown with a real PDF", () => {
  it("converts the text, bold fonts and metadata", async () => {
    const pdf = buildPdf([
      { font: "F1", y: 150, text: "Revenue for 2019 - 2021 was stable." },
      { font: "F1", y: 136, text: "Costs did not change either." },
      { font: "F2", y: 90, text: "Outlook" },
    ]);

    const { markdown, metadata } = await convertPdfToMarkdown(pdf, "https://example.com/doc.pdf");

    expect(markdown).toContain("Revenue for 2019 - 2021 was stable.");
    expect(markdown).toContain("**Outlook**");
    expect(metadata).toMatchObject({
      title: "Quarterly Report",
      author: ["[[Jane Doe]]"],
      published: "2025-06-01",
    });
  });
});
