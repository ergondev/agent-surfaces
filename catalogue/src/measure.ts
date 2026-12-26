// The widths of a transcript and the free space at its end. Pure numbers, so a test and the page use the same ones.

/** `breakout`: an artefact, a picture or a table is wider than the text. `standard`: everything has the width of the text. */
export const MEASURES = { breakout: 'Breakout', standard: 'Standard' } as const;
export type MeasureName = keyof typeof MEASURES;

/** The text has 680 px at the normal text size, and never more than 72% of the panel. An artefact takes 88% of the panel, so it is always clearly wider. */
export const MEASURE = { prose: 680, text: 16, part: 0.72, breakout: 0.88, narrow: 560, edge: 16, narrowEdge: 8 } as const;

/** The CSS of both columns. `em` follows the text size, so a TV keeps the same number of words in a line. `cqi` is the width of the panel. */
export function measureTokens(measure: MeasureName): Readonly<Record<string, string>> {
  const prose = `min(${(MEASURE.prose / MEASURE.text).toFixed(3)}em, ${MEASURE.part * 100}cqi)`,
    narrow = `calc(100cqi - ${MEASURE.edge * 2}px)`;
  return {
    '--prose': prose,
    '--prose-narrow': narrow,
    '--breakout': measure === 'breakout' ? `${MEASURE.breakout * 100}cqi` : prose,
    '--breakout-narrow': measure === 'breakout' ? `calc(100cqi - ${MEASURE.narrowEdge * 2}px)` : narrow,
  };
}

/** The same widths in pixels, for a panel with the normal text size. */
export function widthsAt(panel: number, measure: MeasureName): { readonly prose: number; readonly breakout: number } {
  const small = panel < MEASURE.narrow;
  const prose = small ? panel - MEASURE.edge * 2 : Math.min(MEASURE.prose, panel * MEASURE.part);
  return { prose, breakout: measure === 'standard' ? prose : small ? panel - MEASURE.narrowEdge * 2 : panel * MEASURE.breakout };
}

export interface Tail {
  /** The end of the last reply and of the last row, from the start of the transcript. */
  readonly replyEnd: number;
  readonly lastEnd: number;
  /** The space from the end of the reply to the lower edge of the window. The messages that wait below the reply use it. */
  readonly zone: number;
  /** The height of the composer, with the tray and the approval, over the transcript. */
  readonly cover: number;
  /** The height of one line of the reply. */
  readonly line: number;
  /** The visible height, and the place where the person looks now. */
  readonly view: number;
  readonly top: number;
}

/** Does the view follow the live reply after a scroll? The way up stops it, and the way down to the end starts it again. A place that the page set by itself changes nothing. */
export const followsAfter = (follows: boolean, { was, now, target }: { readonly was: number; readonly now: number; readonly target: number }): boolean =>
  now < was - 1 ? false : now > was && now >= target - 4 ? true : follows;

/** The height that the page needs above and below the window of a thread. The window takes the rest, so its composer is on the screen. Neither the height of the window nor a scroll of the page changes the result. */
export const heightAround = (window: { readonly top: number; readonly bottom: number }, canvasEnd: number, scrolled: number): number => Math.ceil(window.top + scrolled + canvasEnd - window.bottom);

/** The part of the free feed that the sentence above a surface can take, when a thread opens at that surface. */
const LEAD = 0.2;
/** Does the sentence above a surface stand in view with it? In a low window, the surface itself needs the room. `cover` is the composer with all that stands in it. */
export const showsLead = (lead: number, view: number, cover: number): boolean => lead <= (view - cover) * LEAD;

/** The end of the live reply stays in view, also with many messages below it. It keeps a fifth of the part that nothing covers, and at least two lines. */
const KEEP = { part: 0.2, lines: 2 } as const;

/** `target`: the place that follows the reply. `length`: the length of the transcript. It never becomes shorter than what the person sees, so nothing falls down when a message goes away. */
export function tail({ replyEnd, lastEnd, zone, cover, line, view, top }: Tail): { readonly target: number; readonly length: number } {
  const end = Math.max(replyEnd + zone, lastEnd + cover),
    keep = Math.max((view - cover) * KEEP.part, line * KEEP.lines);
  return { target: Math.max(0, Math.min(end - view, replyEnd - keep)), length: Math.max(end, top + view) };
}
