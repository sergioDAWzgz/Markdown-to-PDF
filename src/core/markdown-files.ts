export const MARKDOWN_EXTENSIONS = ["md", "markdown", "mdown", "mkd", "txt"];

export function isMarkdownPath(file: string): boolean {
  return MARKDOWN_EXTENSIONS.some((extension) => file.toLowerCase().endsWith(`.${extension}`));
}
