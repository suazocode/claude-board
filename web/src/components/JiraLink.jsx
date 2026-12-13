import { Pill } from './Pill.jsx';
import { jiraUrl } from '../lib/jira.js';

// The Jira key as a chip that opens the issue; a plain chip when links are off or the key is odd.
export default function JiraLink({ jiraKey }) {
  const href = jiraUrl(jiraKey);
  if (!href) return <Pill tone="src">{jiraKey}</Pill>;
  return (
    <a href={href} target="_blank" rel="noreferrer" title="Open in Jira" onClick={(e) => e.stopPropagation()}
      className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] leading-4 bg-line/60 font-mono text-muted hover:text-accent">
      {jiraKey}<span aria-hidden="true" className="ml-0.5">↗</span>
    </a>
  );
}
