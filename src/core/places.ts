/**
 * Returns the page, counted from 1, of each named place in a PDF made by Chromium. Those PDFs have a
 * plain table with the position of every object. With any other kind the result is empty.
 */
export function pagesOfPlaces(pdf: Buffer): Map<string, number> {
  const places = new Map<string, number>();
  const end = pdf.toString("latin1", Math.max(0, pdf.length - 2048));
  const table = Number(/startxref\s+(\d+)/.exec(end)?.[1] ?? NaN);
  const root = Number(/\/Root (\d+) 0 R/.exec(end)?.[1] ?? NaN);
  const header = /^xref\s+0 (\d+)\s+/.exec(pdf.toString("latin1", table || 0, (table || 0) + 50));
  if (!header) return places;

  const entries = table + header[0].length;
  const read = (id: number): string => {
    if (!(id > 0 && id < Number(header[1]))) return "";
    // Every entry takes 20 bytes, and starts with the position of the object.
    const start = Number(pdf.toString("latin1", entries + id * 20, entries + id * 20 + 10));
    const close = pdf.indexOf("\nendobj", start); // A place may have that name.
    return close === -1 ? "" : pdf.toString("latin1", start, close);
  };
  const reference = (text: string, name: string) => Number(new RegExp(`/${name} (\\d+) 0 R`).exec(text)?.[1] ?? 0);

  const catalog = read(root);
  const numbers = new Map<number, number>();
  const seen = new Set<number>();
  const visit = (id: number): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const node = read(id);
    const children = /\/Kids \[([^\]]*)\]/.exec(node)?.[1];
    if (children === undefined) numbers.set(id, numbers.size + 1);
    else for (const child of children.matchAll(/(\d+) 0 R/g)) visit(Number(child[1]));
  };
  visit(reference(catalog, "Pages"));

  for (const [, name, page] of read(reference(catalog, "Dests")).matchAll(/\/([^\s[\]/<>()]+) \[(\d+) 0 R/g)) {
    const number = numbers.get(Number(page));
    const plain = name!.replace(/#([\da-f]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
    if (number) places.set(plain, number);
  }
  return places;
}
