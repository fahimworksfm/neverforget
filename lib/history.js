// One week as the apps show it: in the 12-week record, the year calendar and
// the week sheet. Shared so both deployment targets send the same shape.

import { formatWeekLabel } from './week.js';

export function historyItem(w, timezone, stake = null) {
  return {
    key: w.week_key,
    label: formatWeekLabel(w.week_key, timezone),
    status: w.status,
    onTime: w.on_time === 1,
    nudgeCount: w.nudge_count,
    holiday: w.holiday_name || null,
    confirmedAt: w.confirmed_at,
    missedAt: w.missed_at,
    streakLost: w.streak_lost,
    planAt: w.plan_at ?? null,
    highFive: w.high_five_at ? { message: w.high_five_msg, at: w.high_five_at } : null,
    stake: stake ? { amount: stake.amount, status: stake.status } : null,
  };
}

// Years are requested by number; anything else is refused.
export function parseYear(raw, now = new Date()) {
  const y = Number(raw);
  const thisYear = now.getUTCFullYear();
  return Number.isInteger(y) && y >= 2000 && y <= thisYear + 1 ? y : null;
}
