import { render, screen } from '@testing-library/react';
import Card from './Card.jsx';

const t = { id: 5, title: 'Fix it', area: 'work', priority: 2, status: 'in_progress' };
const tile = () => screen.getByRole('button', { name: /Fix it/ });

test('a ticket whose agent has finished gets a colour hue and a plain explanation on hover', () => {
  render(<Card ticket={{ ...t, awaiting_input: true }} onOpen={() => {}} />);
  expect(tile().dataset.awaiting).toBe('finished');
  expect(tile().className).toMatch(/bg-warn\/10/);
  expect(tile().getAttribute('title')).toBe('The agent has finished: waiting for you');
});

test('a ticket that is not waiting looks as before', () => {
  render(<Card ticket={{ ...t, awaiting_input: false }} onOpen={() => {}} />);
  expect(tile().dataset.awaiting).toBeUndefined();
  expect(tile().className).not.toMatch(/bg-warn/);
  expect(tile().className).toMatch(/bg-panel/);
  expect(tile().getAttribute('title')).toBeNull();
});

test('a running card is never tinted, even if the row still says it is waiting', () => {
  render(<Card ticket={{ ...t, awaiting_input: true }} running onOpen={() => {}} />);
  expect(tile().dataset.awaiting).toBeUndefined();
  expect(tile().className).not.toMatch(/bg-warn/);
});

test('an archived card is not tinted', () => {
  render(<Card ticket={{ ...t, awaiting_input: true, archived: 1 }} onOpen={() => {}} />);
  expect(tile().dataset.awaiting).toBeUndefined();
});

test('a ticket whose last run failed gets a red tint instead', () => {
  render(<Card ticket={{ ...t, run_failed: true }} onOpen={() => {}} />);
  expect(tile().dataset.awaiting).toBe('failed');
  expect(tile().className).toMatch(/bg-p1\/10/);
  expect(tile().className).not.toMatch(/bg-warn/);
  expect(tile().getAttribute('title')).toBe('The last run failed: open the ticket to see why');
});

test('a failed ticket that is running again or archived is not tinted', () => {
  const a = render(<Card ticket={{ ...t, run_failed: true }} running onOpen={() => {}} />);
  expect(tile().dataset.awaiting).toBeUndefined();
  a.unmount();
  render(<Card ticket={{ ...t, run_failed: true, archived: 1 }} onOpen={() => {}} />);
  expect(tile().dataset.awaiting).toBeUndefined();
});
