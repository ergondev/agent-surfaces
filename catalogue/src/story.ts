// What the threads of the catalogue talk about. It is one story for all pages: an agent repairs the upload of large files, and a
// person decides, chooses and corrects on the way. Each surface stands in the feed at the moment when the agent needs it.
import type { DeliveryEvent } from './delivery.js';
import type { PartName } from './parts.js';
import { FIRST_ASK, FOUND } from './simulation.js';

type Story = readonly DeliveryEvent[];

const open = (text: string): Story => [{ type: 'place', id: 's0', text, state: 'sending' }, { type: 'accept', id: 's0' }];
const say = (text: string): DeliveryEvent => ({ type: 'say', text });
const show = (part: PartName): DeliveryEvent => ({ type: 'part', part });
/** The reply that the agent writes now. It can end with a message of the person, or it stays the live one. */
const write = (text: string): DeliveryEvent => ({ type: 'stream', text });
const read = (id: string, text: string): DeliveryEvent => ({ type: 'place', id, text, state: 'committed' });

const TESTS = 'with ten files of different sizes. The first four arrived, and none of them started again.';
const REVIEW: Story = [say('I looked at all 41 files, and found six things. One is repaired already, and three of them need your decision.'), show('triage')];
const PLANS: Story = [say('Three agents made a working version. I continue with the first one until you choose.'), show('choice')];
/** One message that steers the run, in the feed, and one for the next turn, in the tray. */
const WAITS: Story = [
  { type: 'place', id: 'w1', text: 'Also check the retry limit for large files.', state: 'steering_waiting' },
  { type: 'place', id: 'w2', text: 'Tell Jonas when it is ready.', state: 'queued' },
];

/** The complete working day, with every surface in its place. `picture`: the page has no other place that shows it. */
export const mainStory = ({ picture = false } = {}): Story => [
  ...open(FIRST_ASK),
  say(FOUND),
  show('tools'),
  ...PLANS,
  say('The first version is ready, and I tested it on a slow network. Every file arrived, also the largest one, and each large file needed less than half of the time.'),
  show('results'),
  say('I wrote the new rule for the team page, too.'),
  show('draft'),
  ...(picture ? [say('And this is the picture for the top of the help page.'), show('picture')] : []),
  write('The help page is ready too, with clear words for a person who waits.'),
  read('s1', 'Good. Now look at the rest of the upload code.'),
  ...REVIEW,
  write(`While you decide, I test the repair on a phone, ${TESTS}`),
  ...WAITS,
];

export const triageStory: Story = [...open('Review the upload code before the release.'), ...REVIEW, write(`While you decide, I run the slow network test, ${TESTS}`)];

export const choiceStory: Story = [...open(FIRST_ASK), say(FOUND), ...PLANS, write(`I run the slow network test for all three, ${TESTS}`)];

/** `plain`: the draft is a short letter and not a rule. */
export const draftStory = (plain: boolean): Story => [
  ...open(plain ? 'Write a short reply to Jonas.' : 'Write down the new rule for large uploads.'),
  say(plain ? 'I kept it short, and without technical words.' : 'I used the numbers of the last test, so the rule fits the repair.'),
  show('draft'),
  write(`While you read it, I run the slow network test, ${TESTS}`),
];
