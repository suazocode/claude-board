// The ticket's monday.com item as a chip that opens it. The server only stores https://*.monday.com addresses.
export default function MondayLink({ url }) {
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noreferrer" title="Open in monday.com" onClick={(e) => e.stopPropagation()}
      className="inline-flex items-center rounded-full bg-line/60 px-2 py-0.5 text-[11px] leading-4 text-muted hover:text-accent">
      monday.com<span aria-hidden="true" className="ml-0.5">↗</span>
    </a>
  );
}
