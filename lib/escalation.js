// The ladder.
//
// One-shot stages fire once each, in order, at fixed points on Friday.
// After the last one the week enters "siege": a repeating notification on a
// short interval that does not stop until the week is confirmed. Once the
// deadline passes the week is marked missed -- streak resets, stakes land,
// partner is told -- and the repeating nudge continues through the weekend,
// because she still has to actually do the thing.
//
// Every stage is escapable in exactly one way: confirm the timesheet.

export const STAGES = [
  {
    id: 'morning',
    label: 'gentle',
    at: 10 * 60,
    urgency: 'normal',
    title: 'Timesheet day',
    body: 'It is Friday. Two minutes now beats the whole weekend of remembering.',
    requireInteraction: false,
  },
  {
    id: 'midday',
    label: 'firmer',
    at: 14 * 60,
    urgency: 'normal',
    title: 'Timesheet still open',
    body: 'Still not submitted. This is the easy window — do it before the afternoon eats you.',
    requireInteraction: false,
  },
  {
    id: 'afternoon',
    label: 'eight hours left',
    at: 16 * 60,
    urgency: 'high',
    title: 'Eight hours left',
    body: 'The timesheet is due before Saturday. You have the rest of today and that is it.',
    requireInteraction: true,
  },
  {
    id: 'evening',
    label: 'work is over',
    at: 18 * 60,
    urgency: 'high',
    title: 'Work is over. This is not.',
    body: 'Two minutes now and the whole weekend is clean. Nothing else has to happen tonight.',
    requireInteraction: true,
  },
  {
    id: 'hardstop',
    label: 'politeness is over',
    at: 20 * 60,
    urgency: 'high',
    title: 'Eight o’clock. Politeness is over.',
    body: 'You are home, you have your phone, and this takes two minutes. I will not stop now until it is done.',
    requireInteraction: true,
  },
  {
    id: 'night',
    label: 'two hours',
    at: 22 * 60,
    urgency: 'high',
    title: 'Two hours to deadline',
    body: 'Last comfortable moment. After midnight this becomes a missed week on the record.',
    requireInteraction: true,
  },
  {
    id: 'lastcall',
    label: 'forty-five minutes',
    at: 23 * 60 + 15,
    urgency: 'high',
    title: 'Forty-five minutes',
    body: 'Submit it now. Forty-five minutes and the streak is gone.',
    requireInteraction: true,
  },
];

export const SIEGE_STAGE = {
  id: 'siege',
  label: 'the repeating one',
  clockLabel: '8 PM to midnight',
  urgency: 'high',
  title: 'Timesheet — still not submitted',
  body: 'This will keep going until you confirm. That is the whole design.',
  requireInteraction: true,
};

export const OVERDUE_STAGE = {
  id: 'overdue',
  label: 'still not done',
  clockLabel: 'Weekend',
  urgency: 'high',
  title: 'Overdue timesheet',
  body: 'The deadline passed. It is still not done, and it still has to be done.',
  requireInteraction: true,
};

export const MISSED_STAGE = {
  id: 'missed',
  label: 'missed it',
  clockLabel: 'Midnight',
  urgency: 'high',
  title: 'Missed. Streak reset to zero.',
  body: 'Friday closed with the timesheet unsubmitted. Submit it now to stop the reminders.',
  requireInteraction: true,
};

// The reminder at the time she said she would do it ("I'll do it at…").
export const PLAN_STAGE = {
  id: 'plan',
  label: 'your planned time',
  urgency: 'high',
  title: 'You said now.',
  body: 'This is the time you picked. Two minutes, and the evening is yours.',
  requireInteraction: true,
};

// The times she can promise. The latest is 7 PM, an hour before the siege, so
// a plan can quieten the afternoon but never the evening.
export const PLAN_TIMES = [15 * 60, 17 * 60, 19 * 60];

// Siege starts at 20:00 rather than after the final rung. The evening is when
// she is home, has her phone, and can actually do it -- a ladder that stays
// quiet until 23:00 spends the one workable window saying nothing.
export const SIEGE_BEGINS_AT = 20 * 60;

// The siege tightens as the deadline approaches: the same nudge every fifteen
// minutes reads as background noise by hour three, and the cost of ignoring it
// is not constant -- it rises as the remaining time runs out. Expressed as
// factors of the configured base interval so one setting still controls it.
export const SIEGE_TIGHTENING = [
  { from: 20 * 60, factor: 1 },      // 8pm  -> every 15 min (default base)
  { from: 22 * 60, factor: 2 / 3 },  // 10pm -> every 10 min
  { from: 23 * 60, factor: 1 / 3 },  // 11pm -> every 5 min
];

export function siegeIntervalFor(minutes, baseInterval) {
  let factor = 1;
  for (const step of SIEGE_TIGHTENING) {
    if (minutes >= step.from) factor = step.factor;
  }
  return Math.max(1, Math.round(baseInterval * factor));
}

// On a holiday due-day the ladder is reduced to two gentle rungs and the
// siege is switched off entirely. The timesheet may still genuinely be due,
// so going silent would be wrong -- but 25 escalating notifications on
// Christmas Day is how an app gets deleted, which helps nobody in January.
export const SOFT_RUNG_IDS = new Set(['morning', 'evening']);

// Quiet hours wrap around midnight, e.g. start 22 / end 8.
export function isQuiet(localHour, { quietStart, quietEnd }) {
  if (quietStart === quietEnd) return false;
  if (quietStart < quietEnd) return localHour >= quietStart && localHour < quietEnd;
  return localHour >= quietStart || localHour < quietEnd;
}

// What should happen for this week right now?
//
// Returns one of:
//   {action:'none'}
//   {action:'stage',   stage}   -- fire a one-shot rung of the Friday ladder
//   {action:'plan',    stage, rung} -- her planned time arrived; `rung` is the
//                                 latest ladder rung it stands in for
//   {action:'siege',   stage}   -- repeating pre-deadline nudge
//   {action:'missed'}           -- cross the deadline; state only, no notification
//   {action:'skip'}             -- holiday week ran out; close it without penalty
//   {action:'announce_missed', stage} -- tell both of them it was missed
//   {action:'overdue', stage}   -- repeating post-deadline nudge
//
// `week` is the DB row. `minutes` is minutes into that week's Friday (local).
// `hoursLeft` is hours until the deadline; negative once overdue.
export function decide(week, {
  minutes,
  hoursLeft,
  minutesSinceNudge,
  localHour,
  soften = false,
  config,
}) {
  // A skipped week is finished business, same as a confirmed one.
  if (week.status === 'confirmed' || week.status === 'skipped') return { action: 'none' };

  const pastDeadline = hoursLeft <= 0;

  if (!pastDeadline) {
    // Before Friday has even started there is nothing to say.
    if (minutes < 0) return { action: 'none' };

    // Track ladder progress off `fixed_stage`, never off `stage` -- a siege
    // nudge overwrites `stage`, and reading that would make the ladder lose
    // its place and replay a rung it had already fired.
    const rungs = soften ? STAGES.filter((s) => SOFT_RUNG_IDS.has(s.id)) : STAGES;

    const fired = week.fixed_stage;
    const firedIndex = fired ? rungs.findIndex((s) => s.id === fired) : -1;

    // Fire the latest due rung we have not fired yet. If several came due
    // while the process was down, skip to the most recent rather than
    // dumping the whole backlog on her at once.
    let due = -1;
    for (let i = 0; i < rungs.length; i += 1) {
      if (minutes >= rungs[i].at) due = i;
    }

    // "I'll do it at 5 PM": the ladder stays quiet until then. When the time
    // comes, one reminder fires and stands in for every rung it silenced, so
    // the afternoon's backlog is not dumped on her two minutes later.
    if (week.plan_at != null && minutes < SIEGE_BEGINS_AT) {
      if (minutes < week.plan_at) return { action: 'none' };
      if (!week.plan_fired) return { action: 'plan', stage: PLAN_STAGE, rung: due > firedIndex ? rungs[due] : null };
    }

    if (due > firedIndex) return { action: 'stage', stage: rungs[due] };

    // From 20:00 the siege runs between the remaining fixed rungs, tightening
    // as midnight approaches. Deliberately ignores quiet hours: the deadline
    // is midnight and she is awake. Never runs on a softened day.
    if (!soften && minutes >= SIEGE_BEGINS_AT) {
      const interval = siegeIntervalFor(minutes, config.siegeInterval);
      if (minutesSinceNudge >= interval) return { action: 'siege', stage: SIEGE_STAGE };
    }
    return { action: 'none' };
  }

  // A holiday week that ran out of time is closed as skipped, not missed: no
  // streak reset, no stake, no weekend nagging. The app is not confident
  // enough about someone else's holiday policy to punish her for it.
  if (soften) {
    return week.status === 'skipped' ? { action: 'none' } : { action: 'skip' };
  }

  // Past the deadline. Record the miss the instant it happens -- the streak
  // and the stake should not depend on anyone being awake to hear about it --
  // but hold the announcement until a civilised hour.
  if (week.status !== 'missed') return { action: 'missed' };

  const quiet = isQuiet(localHour, config);
  if (!week.missed_announced_at) {
    return quiet ? { action: 'none' } : { action: 'announce_missed', stage: MISSED_STAGE };
  }
  if (quiet) return { action: 'none' };
  if (minutesSinceNudge >= config.weekendInterval) {
    return { action: 'overdue', stage: OVERDUE_STAGE };
  }
  return { action: 'none' };
}

// Human-readable pressure level, for the UI.
export function pressureLevel(week, { minutes, hoursLeft, soften = false }) {
  if (week.status === 'confirmed') return { level: 0, label: 'Clear' };
  if (week.status === 'skipped') return { level: 0, label: 'Holiday' };
  if (soften) return { level: 1, label: 'Holiday' };
  if (hoursLeft <= 0) return { level: 5, label: 'Overdue' };
  if (minutes >= SIEGE_BEGINS_AT) return { level: 4, label: 'Siege' };
  if (minutes >= 16 * 60) return { level: 3, label: 'Urgent' };
  if (minutes >= 12 * 60) return { level: 2, label: 'Due today' };
  if (minutes >= 0) return { level: 1, label: 'Due today' };
  return { level: 0, label: 'Upcoming' };
}

// Everything the preview picker can fire, in the order it should be offered.
// Built from the ladder itself so the UI can never drift out of step with the
// real times -- the old hard-coded dropdown went stale the moment the siege
// moved to 8 PM.
export const PREVIEWABLE = [...STAGES, SIEGE_STAGE, MISSED_STAGE, OVERDUE_STAGE];

// Whether she can promise `at` right now. Returns an error code, or null.
// `at` null clears the plan. Only an open week before the deadline, and only
// a time still ahead of her.
export function planError(at, { status, minutes, hoursLeft }) {
  if (status !== 'pending' || hoursLeft <= 0) return 'not_open';
  if (at === null) return null;
  if (!PLAN_TIMES.includes(at)) return 'bad_time';
  if (minutes >= at) return 'time_passed';
  return null;
}
