export interface RenderOptions {
  /** Whether images on the web are downloaded. */
  onlineImages: boolean;
  /** Whether text between dollar signs is a formula. */
  dollarFormulas: boolean;
  pageSize: "A4" | "Letter";
  landscape: boolean;
  margins: "narrow" | "normal" | "wide";
  /** Look of the document. */
  style: "standard" | "classic" | "compact";
  /** Whether each page of the PDF has its number. */
  pageNumbers: boolean;
  /** Whether the document gets a table of contents. */
  contents: boolean;
}

export type Destination =
  | { kind: "file"; path: string }
  /** `names` holds the name of each PDF by the path of its source. */
  | { kind: "folder"; path: string; names: Record<string, string> };

export type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

export interface Api {
  /** Opens the file picker. Empty when the user cancels. */
  openFiles(): Promise<string[]>;
  /** Disk path of a dropped file, or an empty string when it is not a Markdown file. */
  droppedPath(file: File): string;
  preview(source: string, options: RenderOptions): Promise<Result<{ url: string; warnings: string[] }>>;
  /** Asks for a file (one source) or a folder (several). Undefined when the user cancels. */
  chooseDestination(sources: string[]): Promise<Destination | undefined>;
  convert(
    source: string,
    destination: Destination,
    options: RenderOptions,
  ): Promise<Result<{ output: string; warnings: string[] }>>;
  showInFolder(file: string): Promise<void>;
  /** Brings the app to the front. */
  focus(): Promise<void>;
  /** Reports when the app window gains or loses focus. */
  onActiveChange(listener: (active: boolean) => void): void;
}
