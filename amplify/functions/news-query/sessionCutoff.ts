// getTickerNews window: stories since 3:30 PM ET of the prior business session, half an hour before the line the
// UI draws as "Before 4PM <day>" (App.tsx getPrevTradeDateCutoff), so the last half hour of the session shows
// under that line. Weekends are skipped; holidays are not.

const ET = 'America/New_York';

const etParts = new Intl.DateTimeFormat('en-US', {
  timeZone: ET, hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});

/** The wall-clock fields of `ms` in New York, read as if they were UTC. */
function etWallAsUtc(ms: number): number {
  const p: Record<string, number> = {};
  for (const { type, value } of etParts.formatToParts(new Date(ms))) if (type !== 'literal') p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** 3:30 PM ET of the prior business session: Sun and Mon go back to Friday, any other day to the day before. */
export function priorSessionCutoff(now: Date = new Date()): Date {
  const wall = new Date(etWallAsUtc(now.getTime()));
  const dow = wall.getUTCDay(); // 0 = Sun, 6 = Sat (ET calendar day)
  const daysBack = dow === 0 ? 2 : dow === 1 ? 3 : 1;
  const target = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() - daysBack, 15, 30, 0);
  // ET offset at that moment (DST changes at 2 AM, never near 3:30 PM).
  const offset = etWallAsUtc(target) - target;
  return new Date(target - offset);
}

/** MySQL DATETIME text in UTC ('YYYY-MM-DD HH:MM:SS'), matching how news.createdAt is stored. */
export const toSqlUtc = (d: Date): string => d.toISOString().slice(0, 19).replace('T', ' ');
