import type { GitLogEntry } from './types';

// Turning the commit log into something readable, at READ time only. Git keeps
// every version; nothing here is ever written back (see the history-model
// research note: the ledger is durable, the meaning is a view).

/** A longer pause than this between two versions starts a new entry. */
const SESSION_GAP_MS = 30 * 60 * 1000;

/** One stretch of work: one or more versions, newest first. Never empty. */
export type HistoryGroup = GitLogEntry[];

export interface HistoryDay {
  label: string;
  groups: HistoryGroup[];
}

const at = (e: GitLogEntry) => new Date(e.timestamp);

/**
 * Split a newest-first log into local days, and each day into stretches of
 * work. `joins` can keep two neighbours apart that the clock would put
 * together.
 *
 * Authors do not split a stretch: an agent and the daemon tidying up after it
 * alternate commit by commit, and would shatter one edit into a dozen entries.
 */
export function groupHistory(
  entries: GitLogEntry[],
  joins: (newer: GitLogEntry, older: GitLogEntry) => boolean = () => true,
  now = new Date(),
): HistoryDay[] {
  const days: HistoryDay[] = [];
  let prev: GitLogEntry | null = null;
  for (const entry of entries) {
    const sameDay = prev !== null && at(prev).toDateString() === at(entry).toDateString();
    if (!sameDay) days.push({ label: dayLabel(at(entry), now), groups: [] });
    const { groups } = days[days.length - 1];
    // Math.abs: clocks differ between machines, so an older commit can carry a
    // later time.
    const near = prev !== null && Math.abs(+at(prev) - +at(entry)) <= SESSION_GAP_MS;
    if (sameDay && near && prev && joins(prev, entry)) groups[groups.length - 1].push(entry);
    else groups.push([entry]);
    prev = entry;
  }
  return days;
}

function dayLabel(day: Date, now: Date): string {
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (day.toDateString() === now.toDateString()) return 'Today';
  if (day.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return day.toLocaleDateString([], {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(day.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

export function timeLabel(e: GitLogEntry): string {
  return at(e).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** "9:14 – 10:02", or a single time when the stretch is one version or lasted
 *  under a minute. */
export function spanLabel(group: HistoryGroup): string {
  const from = timeLabel(group[group.length - 1]);
  const to = timeLabel(group[0]);
  return from === to ? to : `${from} – ${to}`;
}

/** A version named by when it was made, for labels that stand on their own. */
export function versionLabel(e: GitLogEntry): string {
  return `${dayLabel(at(e), new Date())}, ${timeLabel(e)}`;
}

/** Everyone who made a version in the stretch, most recent first. */
export function authorsOf(group: HistoryGroup): string[] {
  return [...new Set(group.map((e) => e.author))];
}

/** First lines of the messages somebody actually wrote, newest first. */
export function notesOf(group: HistoryGroup): string[] {
  return [...new Set(
    group.filter((e) => !e.auto_message && e.message).map((e) => e.message.split('\n')[0]),
  )];
}
