import { describe, expect, it } from "vitest";
import { pagesOfPlaces } from "../../src/core/places";

function createPdf(objects: string[]): Buffer {
  let text = "%PDF-1.4\n";
  const table = ["0000000000 65535 f \n"];
  objects.forEach((object, index) => {
    table.push(`${String(text.length).padStart(10, "0")} 00000 n \n`);
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  return Buffer.from(`${text}xref\n0 ${table.length}\n${table.join("")}trailer\n<</Size 9\n/Root 1 0 R>>\nstartxref\n${text.length}\n%%EOF`, "latin1");
}

describe("pagesOfPlaces", () => {
  it("finds the page of each place, in nested groups of pages", () => {
    const pdf = createPdf([
      "<</Type /Catalog\n/Pages 2 0 R\n/Dests 7 0 R>>",
      "<</Type /Pages\n/Kids [3 0 R 6 0 R]>>",
      "<</Type /Pages\n/Kids [5 0 R 4 0 R]>>",
      "<</Type /Page>>", "<</Type /Page>>", "<</Type /Page>>",
      "<</uno [5 0 R /XYZ 6 329.25 0]\n/a#25C3#25B1o [6 0 R /XYZ 6 1 0]\n/dos [4 0 R /XYZ 0 0 0]>>",
    ]);
    expect(Object.fromEntries(pagesOfPlaces(pdf))).toEqual({ uno: 1, dos: 2, "a%C3%B1o": 3 });
  });

  it("finds nothing in other files", () => {
    expect(pagesOfPlaces(Buffer.from("")).size).toBe(0);
    expect(pagesOfPlaces(Buffer.from("startxref\n5\n%%EOF")).size).toBe(0);
    expect(pagesOfPlaces(createPdf(["<</Type /Catalog\n/Pages 2 0 R>>", "<</Kids [2 0 R 99 0 R]>>"])).size).toBe(0);
  });
});
