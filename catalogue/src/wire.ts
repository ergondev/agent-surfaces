// What a surface and its host say to each other. All surfaces of one thread share one wire, so a person reads each press and
// each answer in one list.
import { h } from './dom.js';

export interface Line {
  readonly from: 'you' | 'agent' | 'host';
  readonly text: string;
}

const FROM: Readonly<Record<Line['from'], string>> = { you: 'You', agent: 'Agent', host: 'Host' };
/** The list on the page is short. The last line stands first. */
const LONG = 8;

export class Wire {
  lines: readonly Line[] = [];
  /** All lines since the start, so each one keeps its own number. */
  private said = 0;

  constructor(private readonly changed: () => void = () => undefined) {}

  say(from: Line['from'], text: string): void {
    this.said++;
    this.lines = [{ from, text }, ...this.lines].slice(0, LONG);
    this.changed();
  }

  clear(): void {
    this.lines = [];
  }

  draw(): HTMLElement {
    return h(
      'section',
      { class: 'doc traffic', 'aria-label': 'Traffic with the host' },
      h('h2', null, 'What went over the wire'),
      this.lines.length === 0
        ? h('p', { class: 'as-caption' }, 'Nothing yet. Use a surface in the thread.')
        : h('ol', { 'aria-live': 'polite' }, this.lines.map(({ from, text }, i) => h('li', { 'data-k': this.said - i }, h('span', { class: 'traffic-from' }, FROM[from]), h('span', null, text)))),
    );
  }
}
