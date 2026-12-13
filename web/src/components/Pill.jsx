const TONES = {
  default: 'bg-line/60 text-muted',
  work: 'bg-work-bg text-work',
  home: 'bg-home-bg text-home',
  p1: 'bg-p1/10 text-p1',
  src: 'bg-line/60 font-mono text-muted',
  lock: 'bg-warn/10 text-warn',
};

export function Pill({ children, tone = 'default', title }) {
  return <span title={title} className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] leading-4 ${TONES[tone] || TONES.default}`}>{children}</span>;
}

export default Pill;
