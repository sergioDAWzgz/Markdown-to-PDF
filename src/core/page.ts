import type { RenderOptions } from "../api";

export const MARGIN_INCHES: Record<RenderOptions["margins"], number> = { narrow: 0.5, normal: 0.8, wide: 1.25 };

/** Size of the text of each style, in points. */
export const TEXT_POINTS: Record<RenderOptions["style"], number> = { standard: 11, classic: 11, compact: 9.5 };

/** Text smaller than this is hard to read, in points. */
export const SMALLEST_POINTS = 7;

const PIXELS_PER_INCH = 96;
const PAPER_INCHES = { A4: [210 / 25.4, 297 / 25.4], Letter: [8.5, 11] } as const;

/** Width of the page without its margins, in pixels. */
export function pageWidth({ pageSize, margins }: RenderOptions, landscape: boolean): number {
  const paper = PAPER_INCHES[pageSize][landscape ? 1 : 0];
  return Math.round((paper - 2 * MARGIN_INCHES[margins]) * PIXELS_PER_INCH);
}

/** The room of an A4 page with normal margins and standard text, which other widths were chosen for. */
export const USUAL_ROOM = 43.6;

/** Width of a portrait page without its margins, relative to the size of its text. */
export function pageRoom(options: RenderOptions): number {
  return (pageWidth(options, false) / PIXELS_PER_INCH) * (72 / TEXT_POINTS[options.style]);
}
