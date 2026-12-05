const $ = (id) => document.getElementById(id);
let state = null;
let poller = null;

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Only bounce to login for an expired session, never for a failed login
    // attempt -- otherwise the form resets before the error can be read.
    if (res.status === 401 && !path.endsWith('/login')) showLogin();
    throw Object.assign(new Error(body.error || res.statusText), body, { status: res.status });
  }
  return body;
}

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
const isStandalone =
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

function showLogin() {
  $('login').classList.remove('hide');
  $('app').classList.add('hide');
  if (poller) clearInterval(poller);
  poller = null;
}

// Installed by every path that reaches a logged-in state. Installing it only
// in the boot path meant logging in via the form left the view frozen on its
// first response.
function startLive() {
  if (poller) clearInterval(poller);
  poller = setInterval(() => refresh().catch(() => {}), 60_000);
}

// Fraction of Friday still available, 0..1. Drives the ring.
function remainingFraction(week) {
  // A resolved week shows a full ring; an empty one reads as "you ran out".
  if (week.status === 'confirmed' || week.status === 'skipped') return 1;
  if (week.hoursLeft <= 0) return 0;
  if (week.minutesIntoDueDay < 0) return 1;
  return Math.max(0, Math.min(1, 1 - week.minutesIntoDueDay / 1440));
}

function drawRing(fraction) {
  const el = $('ringFill');
  const c = 2 * Math.PI * Number(el.getAttribute('r'));
  el.style.strokeDasharray = String(c);
  el.style.strokeDashoffset = String(c * (1 - fraction));
  // A round cap leaves a dot on an empty ring; hide it.
  el.style.opacity = fraction > 0 ? '1' : '0';
}

function render() {
  const { week, pressure, streak, best, stakes, names } = state;
  const owner = names.owner;
  const big = $('status');
  let mode = 'open';
  if (week.status === 'confirmed') {
    mode = 'done';
    big.textContent = 'Done.';
    $('heroSub').textContent = week.onTime
      ? `${owner} submitted ${week.label} on time.`
      : `${owner} submitted ${week.label}, late.`;
  } else if (week.status === 'skipped') {
    mode = 'holiday';
    big.textContent = 'Holiday';
    $('heroSub').textContent = `${week.label} was a holiday. Nothing owed.`;
  } else if (week.hoursLeft <= 0) {
    mode = 'over';
    big.textContent = 'Missed.';
    $('heroSub').textContent = `${week.label} closed unsubmitted.`;
  } else {
    const h = Math.floor(week.hoursLeft);
    const left =
      h >= 24
        ? `${Math.floor(h / 24)}d ${h % 24}h`
        : h >= 1
          ? `${h}h`
          : `${Math.max(1, Math.ceil(week.hoursLeft * 60))} min`;
    big.textContent = 'Not yet.';
    const plan =
      week.planAt != null && !week.planFired && week.minutesIntoDueDay < week.planAt
        ? ` ${owner} plans to do it at ${ui.clock(week.planAt)}.`
        : '';
    $('heroSub').textContent = `${owner} has not submitted ${week.label} yet. ${left} left.${plan}`;
  }
  big.classList.toggle('is-long', big.textContent.length > 5);
  drawRing(remainingFraction(week));
  document.body.dataset.pressure = String(pressure.level);
  document.body.dataset.state = mode;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', getComputedStyle(document.body).getPropertyValue('--bg').trim());
  $('pressurePill').textContent = pressure.label;

  $('nudgeBox').classList.toggle('hide', mode === 'done' || mode === 'holiday');
  renderNudge();
  renderHighFive(mode === 'done');
  $('streak').textContent = streak;
  $('best').textContent = best;
  $('nudges').textContent = week.nudgeCount;

  ui.renderWeeks($('weeks'), state.history, (w) => ui.weekSheet(w));

  const owed = stakes.ledger.filter((s) => s.status === 'owed');
  $('stakesCard').classList.toggle('hide', !stakes.enabled);
  $('ledger').innerHTML = owed.length
    ? owed
        .map(
          (s) =>
            `<div class="row"><span class="row-k">${s.week}</span>` +
            `<span class="row-v">$${s.amount} <button class="btn btn-ghost btn-sm" style="margin-left:8px" data-settle="${s.week}">Settle</button></span></div>`
        )
        .join('') +
      `<div class="row"><span class="row-k">Total</span><span class="row-v">$${stakes.outstanding}</span></div>`
    : '<div class="hint">Nothing outstanding.</div>';

  for (const btn of document.querySelectorAll('[data-settle]')) {
    btn.onclick = async () => {
      try {
        state = await api(`/api/stakes/${btn.dataset.settle}/settle`, { method: 'POST', body: '{}' });
        render();
        ui.toast('Marked as settled.', { kind: 'ok' });
      } catch (e) {
        ui.toast(`Could not settle (${e.error || e.status || 'no connection'}).`, { kind: 'bad' });
      }
    };
  }

  $('iosBanner').classList.toggle('hide', !(isIOS && !isStandalone));
}

async function refresh() {
  state = await api('/api/state');
  render();
  updateNotifState();
}

async function updateNotifState() {
  const el = $('notifState');
  if (!('Notification' in window) || !('serviceWorker' in navigator)) {
    el.textContent = 'Not supported';
    return;
  }
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  const on = Notification.permission === 'granted' && Boolean(sub);
  el.textContent = on ? 'On' : Notification.permission === 'denied' ? 'Blocked' : 'Off';
  $('enableBtn').classList.toggle('hide', on);
  if (!on) $('notifPanel').open = true;
}

async function enablePush() {
  if (isIOS && !isStandalone) {
    ui.toast('On iPhone, add this to the Home Screen first: Share → Add to Home Screen.', { kind: 'info', seconds: 8 });
    return;
  }
  if ((await Notification.requestPermission()) !== 'granted') {
    ui.toast('Notifications were not allowed. Turn them on in the phone settings for this app.', { kind: 'bad', seconds: 8 });
    return;
  }
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const { key } = await api('/api/vapid');
  if (!key) {
    ui.toast('The server is missing its notification keys.', { kind: 'bad' });
    return;
  }
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    });
  }
  await api('/api/subscribe', {
    method: 'POST',
    body: JSON.stringify({ subscription: sub.toJSON(), label: navigator.userAgent.slice(0, 80) }),
  });
  await updateNotifState();
  ui.toast('Notifications are on for this phone.', { kind: 'ok' });
}

$('loginBtn').onclick = async () => {
  const err = $('loginError');
  err.classList.add('hide');
  try {
    const { role } = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ code: $('code').value.trim() }),
    });
    if (role === 'owner') {
      window.location.href = '/';
      return;
    }
    $('login').classList.add('hide');
    $('app').classList.remove('hide');
    await refresh();
    startLive();
  } catch (e) {
    err.textContent =
      e.error === 'codes_not_configured'
        ? 'The server cannot see its access codes. Check the Netlify environment variables.'
        : e.status === 401
          ? 'That code did not work.'
          : `Login failed (HTTP ${e.status || '?'}).`;
    err.classList.remove('hide');
  }
};

$('code').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('loginBtn').click();
});

// ------------------------------------------------------------------ nudge
//
// The partner picks a tone or writes their own line, sees exactly what will
// land on her lock screen, and sees when the next nudge is allowed before
// tapping rather than after being refused.

const TONES = {
  friendly: 'Timesheet? Two minutes and the weekend is ours.',
  firm: 'Still not submitted. Please do it now. It takes two minutes.',
};
let tone = 'friendly';

function nudgeMessage() {
  return tone === 'own' ? $('nudgeText').value.trim() || TONES.friendly : TONES[tone];
}

function renderNudge() {
  if (!state) return;
  for (const chip of document.querySelectorAll('[data-tone]')) {
    chip.setAttribute('aria-pressed', String(chip.dataset.tone === tone));
  }
  $('nudgeOwn').classList.toggle('hide', tone !== 'own');
  $('nudgeTitle').textContent = `A nudge from ${state.names?.partner || 'your partner'}`;
  $('nudgePreview').textContent = nudgeMessage();
  $('nudgeLands').textContent = `This is what lands on ${state.names.owner}'s phone.`;

  const at = state.nudge?.availableAt ? new Date(state.nudge.availableAt) : null;
  const waiting = at && at.getTime() > Date.now();
  $('nudgeBtn').disabled = Boolean(waiting);
  $('nudgeBtn').textContent = waiting ? 'Nudge sent recently' : 'Send nudge';
  $('nudgeWhen').textContent = waiting
    ? `One nudge an hour. The next one is available at ${at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.`
    : 'One nudge an hour.';
}

for (const chip of document.querySelectorAll('[data-tone]')) {
  chip.onclick = () => {
    tone = chip.dataset.tone;
    renderNudge();
    if (tone === 'own') $('nudgeText').focus();
  };
}
$('nudgeText').addEventListener('input', renderNudge);

$('nudgeBtn').onclick = async () => {
  $('nudgeBtn').disabled = true;
  try {
    const { delivered } = await api('/api/nudge', {
      method: 'POST',
      body: JSON.stringify({ message: nudgeMessage() }),
    });
    ui.toast(
      delivered ? 'Nudge sent.' : `Sent, but ${state.names.owner} has no phone set up for reminders yet.`,
      { kind: delivered ? 'ok' : 'info' }
    );
    await refresh();
  } catch (err) {
    ui.toast(
      err.error === 'rate_limited'
        ? `Already nudged recently. Try again in ${err.retryInMinutes} min.`
        : err.error === 'already_confirmed'
          ? `${state.names.owner} already submitted it.`
          : 'Could not send.',
      { kind: err.error === 'already_confirmed' ? 'info' : 'bad' }
    );
    await refresh().catch(() => {});
  }
};

// ------------------------------------------------------------- high five
//
// Once she has confirmed, the partner can say well done: once per week,
// shown on her Done screen and sent as one gentle notification.

function renderHighFive(done) {
  const box = $('highFiveBox');
  box.classList.toggle('hide', !done);
  if (!done) return;
  const sent = state.week.highFive;
  $('highFiveText').closest('.field').classList.toggle('hide', Boolean(sent));
  $('highFiveBtn').classList.toggle('hide', Boolean(sent));
  $('highFiveWhen').textContent = sent
    ? `Sent: “${sent.message}”`
    : `One per week. It shows on ${state.names.owner}'s Done screen.`;
}

$('highFiveBtn').onclick = async () => {
  $('highFiveBtn').disabled = true;
  try {
    state = await api('/api/highfive', {
      method: 'POST',
      body: JSON.stringify({ message: $('highFiveText').value }),
    });
    render();
    ui.toast('High five sent.', { kind: 'ok' });
  } catch (err) {
    ui.toast(err.error === 'already_sent' ? 'Already sent this week.' : 'Could not send.', { kind: 'bad' });
  } finally {
    $('highFiveBtn').disabled = false;
  }
};

$('yearBtn').onclick = () =>
  ui.yearSheet({
    load: (year) => api(`/api/history?year=${year}`),
    onOpen: (w) => ui.weekSheet(w),
  });

// Re-check the cooldown each minute so the button frees itself on time.
setInterval(renderNudge, 30_000);

$('reveal').onclick = () => {
  const f = $('code');
  const hidden = f.type === 'password';
  f.type = hidden ? 'text' : 'password';
  $('reveal').textContent = hidden ? 'Hide' : 'Show';
};

$('enableBtn').onclick = enablePush;
$('testBtn').onclick = async () => {
  const { delivered, configured } = await api('/api/test-push', { method: 'POST', body: '{}' });
  if (!configured) ui.toast('The server is missing its notification keys.', { kind: 'bad' });
  else if (!delivered) ui.toast('Turn notifications on for this phone first.', { kind: 'info' });
  else ui.toast('Test sent. It should arrive in a few seconds.', { kind: 'ok' });
};
$('logout').onclick = async (e) => {
  e.preventDefault();
  await api('/api/logout', { method: 'POST', body: '{}' });
  showLogin();
};

(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  try {
    const { role } = await api('/api/session');
    if (role === 'owner') {
      window.location.href = '/';
      return;
    }
    if (!role) return showLogin();
    $('login').classList.add('hide');
    $('app').classList.remove('hide');
    await refresh();
    startLive();
  } catch {
    showLogin();
  }
})();
