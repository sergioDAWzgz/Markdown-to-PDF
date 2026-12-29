import { randomUUID } from "node:crypto";
import { escapeHtml } from "./document";

/** Something that is drawn apart from the text. */
export interface Insert {
  kind: "formula" | "diagram";
  source: string;
  /** On its own line, instead of within the text. */
  display: boolean;
  /** Columns of the table it is in, if it is in one. */
  columns?: number | undefined;
  /** It is in a heading, where the text may be larger. */
  heading?: boolean | undefined;
}

/** HTML for a formula, an SVG file for a diagram. */
export type Drawing =
  | {
      content: string;
      /** It is a formula that shrinks when it does not fit. */
      shrinks?: boolean;
    }
  | { error: string };

/**
 * Drawings are trusted HTML that the sanitizer would break. The document holds a placeholder for
 * each one until it is sanitized. Their random id cannot be forged by a document.
 */
export class Inserts {
  readonly items: Insert[] = [];
  readonly #id = randomUUID();
  readonly #placeholder = new RegExp(`${this.#id}-(\\d+);`, "g");
  readonly #tagOrPlaceholder = new RegExp(`<[^>]*>|${this.#placeholder.source}`, "g");

  add(insert: Insert): string {
    return `${this.#id}-${this.items.push(insert) - 1};`;
  }

  /** Replaces the placeholders in plain text by what the author wrote. */
  toSources(text: string): string {
    return text.replace(this.#placeholder, (_, index: string) => this.items[Number(index)]!.source);
  }

  /** The drawings that go in a part of the document. */
  within(html: string): Insert[] {
    return [...html.matchAll(this.#placeholder)].map((match) => this.items[Number(match[1])]!);
  }

  withoutDiagrams(html: string): string {
    return html.replace(this.#placeholder, (match, index: string) => (this.items[Number(index)]!.kind === "diagram" ? "" : match));
  }

  /**
   * Puts the drawings in sanitized HTML. A placeholder can end up inside an attribute, where a
   * drawing would let the document add attributes of its own, so there it becomes escaped text.
   */
  fill(html: string, contents: string[]): string {
    return html.replace(this.#tagOrPlaceholder, (match, index?: string) =>
      index === undefined
        ? match.replace(this.#placeholder, (_, inner: string) => escapeHtml(this.items[Number(inner)]!.source))
        : contents[Number(index)]!,
    );
  }
}
