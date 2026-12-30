// Every page of the catalogue, in the order in which a person meets them. The complete agent UI stands first, then the live
// surfaces, then the foundations. The 29 primitives are the reference at the end.
import type { Page } from '../page.js';
import { compositePages } from './composites.js';
import { diskPlannerPage } from './disk-planner.js';
import { foundations } from './foundations.js';
import { approvalPage, deliveryPage, transcriptPage } from './messages.js';
import { primitivePages } from './primitives.js';
import { richTranscriptPage, richTranscriptPages } from './rich-transcript.js';
import { workspacePage } from './workspace.js';

/** The page behind the plain address of the catalogue. */
export const HOME = 'workspace';

export const allPages = (): readonly Page[] => [
  workspacePage(),
  transcriptPage(),
  richTranscriptPage(),
  deliveryPage(),
  approvalPage(),
  ...compositePages(),
  diskPlannerPage(),
  ...richTranscriptPages(),
  ...foundations,
  ...primitivePages(),
];
