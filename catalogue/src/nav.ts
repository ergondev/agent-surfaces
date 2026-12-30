// The list of pages. The agent UI stands first, and the reference is closed at the end, so 29 parts never hide the surfaces that
// they make. Pure, so a test reads the same list as a person.
import type { Area, Page } from './page.js';

type Entry = Pick<Page, 'path' | 'title' | 'area' | 'group' | 'summary'>;

/** `closed`: only its title is visible, until a person opens it, searches in it or reads one of its pages. */
export const AREAS: Readonly<Record<Area, { readonly title: string; readonly closed?: true }>> = {
  live: { title: 'Agent UI and live surfaces' },
  transcript: { title: 'Rich transcript components' },
  foundations: { title: 'Foundations' },
  reference: { title: 'Reference: Primitives', closed: true },
};

/** The page that shows all parts of the reference together. It is not one of them. */
const OVERVIEW = 'primitives';

export interface NavGroup {
  /** Null: the pages stand directly below the title of the area. */
  readonly title: string | null;
  readonly pages: readonly Entry[];
}
export interface NavArea {
  readonly id: Area;
  readonly title: string;
  /** Null: it has no switch, because it is always open or because a search opened it. */
  readonly open: boolean | null;
  /** The number of parts in it, also while it is closed. */
  readonly count: number;
  readonly groups: readonly NavGroup[];
}

export interface NavState {
  /** The page on the screen. */
  readonly path: string;
  /** What a person typed into the search field. */
  readonly query: string;
  /** What a person chose for the reference. Null: the list decides. */
  readonly reference: boolean | null;
}

const wordsOf = (query: string): readonly string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

/** Every word must be in the name, the chapter, the path or the summary of a page. */
export function findPages<T extends Entry>(pages: readonly T[], query: string): readonly T[] {
  const words = wordsOf(query);
  return pages.filter(({ title, group, path, summary }) => {
    const text = `${title} ${group} ${path} ${summary}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** The page that Enter opens: one with the words in its name, before one that only speaks about them. */
export function bestMatch<T extends Entry>(pages: readonly T[], query: string): T | undefined {
  const words = wordsOf(query),
    found = words.length === 0 ? [] : findPages(pages, query);
  return found.find(({ title }) => title.toLowerCase().startsWith(words[0] ?? '')) ?? found.find(({ title }) => words.every((word) => title.toLowerCase().includes(word))) ?? found[0];
}

export function navOf(pages: readonly Entry[], { path, query, reference }: NavState): readonly NavArea[] {
  const searches = wordsOf(query).length > 0,
    found = searches ? findPages(pages, query) : pages;
  return (Object.keys(AREAS) as Area[]).flatMap((id): NavArea[] => {
    const own = found.filter((page) => page.area === id);
    if (own.length === 0) return [];
    const { title, closed } = AREAS[id],
      open = closed && !searches ? (reference ?? pages.some((page) => page.area === id && page.path === path)) : null;
    const chapters = closed ? [...new Set(own.map((page) => page.group))] : [null];
    return [
      {
        id,
        title,
        open,
        count: own.filter((page) => page.path !== OVERVIEW).length,
        groups: open === false ? [] : chapters.map((chapter) => ({ title: chapter, pages: chapter === null ? own : own.filter((page) => page.group === chapter) })),
      },
    ];
  });
}
