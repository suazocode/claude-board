// Rows cached by earlier versions may be DMs. Both Slack sources leave DMs out, so such rows are deleted on each poll
// and hidden from summary() in the meantime. GLOB is case-sensitive: channel ids are upper case and DM ids start with D.
import { run } from '../db.js';

export const CHANNELS_ONLY = "kind <> 'dm' AND channel NOT GLOB 'D*'";
export const removeDmRows = (db) => run(db, "DELETE FROM slack_inbox WHERE kind = 'dm' OR channel GLOB 'D*'");
