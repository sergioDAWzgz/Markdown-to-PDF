export function decodeSource(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const YAML_KEY = /^("[^"]*"|'[^']*'|[^\s:#-][^:]*):(\s|$)/;
const YAML_OTHER_LINE = /^(\s|#|- |-$|[\]}]|$)/;

/** Removes a leading YAML block, but not prose that merely sits between two horizontal rules. */
export function stripFrontMatter(source: string): string {
  if (!/^---[ \t]*\r?\n/.test(source)) return source;
  const lines = source.split("\n");
  const end = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)\s*$/.test(line));
  const block = lines.slice(1, end);
  const isYaml =
    end > 1 &&
    block[0]!.trim() !== "" &&
    block.some((line) => YAML_KEY.test(line)) &&
    block.every((line) => YAML_KEY.test(line) || YAML_OTHER_LINE.test(line));
  return isYaml ? lines.slice(end + 1).join("\n") : source;
}
