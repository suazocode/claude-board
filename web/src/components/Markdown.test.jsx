// web/src/components/Markdown.test.jsx
import { render } from '@testing-library/react';
import Markdown from './Markdown.jsx';

test('renders blocks and inlines as elements, never as raw HTML', () => {
  const { container } = render(<Markdown text={'## Head\n\nA **bold** `code` <b>raw</b>\nnext line\n\n- one\n- [x] done\n\n1. first\n\n> quote\n\n---\n\n```sql\nselect 1;\n```'} />);
  const root = container.firstChild;
  expect(root.className).toBe('md');
  expect(root.querySelector('h2').textContent).toBe('Head');
  expect(root.querySelector('p strong').textContent).toBe('bold');
  expect(root.querySelector('p code').textContent).toBe('code');
  expect(root.querySelector('p').textContent).toContain('<b>raw</b>'); // shown as text
  expect(root.querySelector('p b')).toBeNull();
  expect(root.querySelector('p br')).toBeTruthy();
  expect([...root.querySelectorAll('ul > li')].map((li) => li.textContent)).toEqual(['one', 'done']);
  const box = root.querySelector('li.task input[type=checkbox]');
  expect(box.checked).toBe(true);
  expect(root.querySelector('ol > li').textContent).toBe('first');
  expect(root.querySelector('blockquote p').textContent).toBe('quote');
  expect(root.querySelector('hr')).toBeTruthy();
  expect(root.querySelector('pre code').textContent).toBe('select 1;');
});

test('links open externally and only http(s)/mailto become links', () => {
  const { container } = render(<Markdown text={'[ok](https://example.com) [mail](mailto:a@b.c) [bad](javascript:nope) https://x.y/z'} />);
  const links = [...container.querySelectorAll('a')];
  expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com', 'mailto:a@b.c', 'https://x.y/z']);
  links.forEach((a) => { expect(a.getAttribute('target')).toBe('_blank'); expect(a.getAttribute('rel')).toBe('noreferrer'); });
  expect(container.textContent).toContain('bad');
});

test('a click on a link does not bubble to the card behind it', () => {
  const onClick = vi.fn();
  const { container } = render(<div onClick={onClick}><Markdown text="[x](https://example.com)" /></div>);
  container.querySelector('a').addEventListener('click', (e) => e.preventDefault()); // jsdom: no navigation
  container.querySelector('a').click();
  expect(onClick).not.toHaveBeenCalled();
});

test('tables, ordered start, nested lists, extra className and empty text', () => {
  const { container } = render(<Markdown className="mt-1" text={'| a | b |\n| --- | --- |\n| 1 |\n\n3. c\n\n- outer\n  - inner'} />);
  const root = container.firstChild;
  expect(root.className).toBe('md mt-1');
  expect([...root.querySelectorAll('th')].map((c) => c.textContent)).toEqual(['a', 'b']);
  expect([...root.querySelectorAll('td')].map((c) => c.textContent)).toEqual(['1', '']); // ragged row padded
  expect(root.querySelector('ol').getAttribute('start')).toBe('3');
  expect(root.querySelector('ul > li > ul > li').textContent).toBe('inner');
  expect(root.querySelector('ul > li > p')).toBeNull(); // a lone paragraph in an item renders inline
  expect(render(<Markdown text="" />).container.firstChild).toBeNull();
});

test('a loose list item keeps its paragraphs', () => {
  const { container } = render(<Markdown text={'- first para\n\n  second para\n- next'} />);
  const [first, second] = container.querySelectorAll('ul > li');
  expect([...first.querySelectorAll(':scope > p')].map((p) => p.textContent)).toEqual(['first para', 'second para']);
  expect(second.querySelector('p')).toBeNull();
});

test('a task item keeps its text and nested list in one column; the checkbox click does not bubble', () => {
  const onClick = vi.fn();
  const { container } = render(<div onClick={onClick}><Markdown text={'- [ ] parent **bold** tail\n  - child'} /></div>);
  expect(container.querySelector('li.task > div > strong').textContent).toBe('bold');
  expect(container.querySelector('li.task > div > ul > li').textContent).toBe('child');
  container.querySelector('li.task > input').click();
  expect(onClick).not.toHaveBeenCalled();
});

test('a table sits in a horizontal scroller', () => {
  const { container } = render(<Markdown text={'| a |\n| --- |\n| 1 |'} />);
  expect(container.querySelector('.md > div.overflow-x-auto > table')).toBeTruthy();
});
