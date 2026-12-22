import { openDb } from './src/db.js'; import { makeSecrets } from './src/slack/secrets.js'; import { SlackInbox } from './src/slack/inbox.js'; import { JiraSync } from './src/jira/sync.js'; import { setSetting } from './src/settings.js';
const db = openDb(':memory:'); setSetting(db, 'jira_base_url', 'https://x.atlassian.net'); setSetting(db, 'jira_email', 'a@example.com');
const seen = [];
const fetchImpl = async (u, i) => { seen.push(String(u)); const b = { ok: true, user_id: 'U123456', user: 'chris', accountId: 'a1', displayName: 'Chris', messages: { matches: [] }, issues: [], isLast: true }; return { ok: true, status: 200, headers: new Headers(), json: async () => b, text: async () => JSON.stringify(b) }; };
const t = Date.now();
console.log('slack', await new SlackInbox({ db, secrets: makeSecrets(), fetchImpl }).setToken('xoxp-made-up-1')); console.log('ms', Date.now() - t);
console.log('jira', await new JiraSync({ db, secrets: makeSecrets(), fetchImpl }).setToken('made-up-2'));
const again = makeSecrets(); console.log('after restart', await again.get('slack_token'), await again.get('jira_token'));
await again.del('slack_token'); await again.del('jira_token'); console.log('cleared', JSON.stringify([await again.get('slack_token'), await again.get('jira_token')])); process.exit(0);
