import type { Config } from '@netlify/functions';
import {
  COOKIE,
  issueToken,
  verifyToken,
  roleForCode,
  parseCookies,
  cookieString,
} from '../../lib/auth.js';
import {
  env,
  envSource,
  hasNetlifyGlobal,
  getSettings,
  saveSettings,
  addSub,
  dropSub,
  getSubs,
  getStakes,
  settleStake,
  getWeek,
  getFlag,
  setFlag,
  clearHistory,
} from '../lib/store.mjs';
import { publicKey, pushConfigured, sendTo } from '../lib/push.mjs';
import {
  buildState,
  confirmWeek,
  unconfirmWeek,
  runTick,
  markWeekHoliday,
  setPlan,
  sendHighFive,
  yearHistory,
} from '../lib/core.mjs';
import { parseYear } from '../../lib/history.js';
import { NUDGE_COOLDOWN_MS, cleanNudgeMessage, WEEK_KEY } from '../../lib/nudge.js';
import { weekKeyFor } from '../../lib/week.js';
import { PREVIEWABLE } from '../../lib/escalation.js';
import { validateSettingsPatch } from '../../lib/settings.js';
import { createThrottle, clientKey } from '../../lib/throttle.js';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });

function sessionRole(req: Request): string | null {
  const secret = env('SESSION_SECRET');
  if (!secret) return null;
  return verifyToken(parseCookies(req.headers.get('cookie'))[COOKIE], secret);
}


// Module scope so it survives across invocations on a warm instance.
const loginThrottle = createThrottle();

export default async (req: Request) => {
  const { pathname } = new URL(req.url);
  const route = pathname.replace(/^\/api\/?/, '');
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};

  // ------------------------------------------------------------ public
  if (route === 'session') {
    // Booleans only, never values. Without this there is no way to tell a
    // mistyped code from a server that cannot see its own configuration --
    // both surface to the user as a failed login.
    return json({
      role: sessionRole(req),
      codesConfigured: Boolean(env('OWNER_CODE')),
      config: {
        ownerCode: Boolean(env('OWNER_CODE')),
        partnerCode: Boolean(env('PARTNER_CODE')),
        sessionSecret: Boolean(env('SESSION_SECRET')),
        vapidPublic: Boolean(env('VAPID_PUBLIC_KEY')),
        vapidPrivate: Boolean(env('VAPID_PRIVATE_KEY')),
      },
      // Distinguishes "the variable is not set on the site" from "it is set
      // but this runtime exposes it somewhere else". Names and booleans only.
      diag: {
        netlifyGlobal: hasNetlifyGlobal(),
        ownerCodeFrom: envSource('OWNER_CODE'),
        visibleEnvNames: Object.keys(process.env).filter((k) =>
          ['OWNER_CODE', 'PARTNER_CODE', 'SESSION_SECRET', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'TZ_HOUSEHOLD', 'VAPID_CONTACT'].includes(k)
        ),
      },
    });
  }

  if (route === 'login' && req.method === 'POST') {
    const secret = env('SESSION_SECRET');
    if (!secret || !env('OWNER_CODE')) return json({ error: 'codes_not_configured' }, 500);

    // Keyed per client, and held in memory rather than in Blobs. A global
    // counter would let a stranger's wrong guesses lock Maria out of her own
    // app; persisting each failure would let anonymous traffic drive unbounded
    // metered writes. Both are worse than the guessing they defend against.
    const who = clientKey(req.headers);
    const gate = loginThrottle.check(who);
    if (gate.locked) {
      return json({ error: 'locked_out', retryInSeconds: gate.retryInSeconds }, 429);
    }

    const role = roleForCode((body as any).code, {
      ownerCode: env('OWNER_CODE'),
      partnerCode: env('PARTNER_CODE'),
    });

    if (!role) {
      loginThrottle.fail(who);
      return json({ error: 'bad_code' }, 401);
    }

    loginThrottle.reset(who);
    return json({ role }, 200, { 'Set-Cookie': cookieString(issueToken(role, secret)) });
  }

  if (route === 'logout' && req.method === 'POST') {
    return json({ ok: true }, 200, { 'Set-Cookie': cookieString('', { maxAge: 0 }) });
  }

  // ----------------------------------------------------------- gated
  const role = sessionRole(req);
  if (!role) return json({ error: 'not_authenticated' }, 401);
  const ownerOnly = () => role === 'owner';

  // Every state-changing route must be POST. The session cookie is
  // SameSite=Lax, which still rides along on top-level GET navigations, so
  // without this a bare link to /api/confirm would silently close her week.
  // The Express target gets this free from app.post(); this is the parity fix.
  const MUTATING =
    /^(confirm|unconfirm|subscribe|unsubscribe|nudge|test-push|tick|preview|reset|plan|highfive|stakes\/[\d-]+\/settle|weeks\/[\d-]+\/holiday)$/;
  if (MUTATING.test(route) && req.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405);
  }

  switch (route) {
    case 'state':
      return json(await buildState(role));

    case 'vapid':
      return json({ key: publicKey() });

    case 'subscribe': {
      const { subscription, label } = body as any;
      if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
        return json({ error: 'bad_subscription' }, 400);
      }
      const devices = await addSub(role as any, {
        endpoint: subscription.endpoint,
        keys: subscription.keys,
        label,
        created_at: new Date().toISOString(),
      });
      return json({ ok: true, devices });
    }

    case 'unsubscribe': {
      const { endpoint } = body as any;
      if (endpoint) await dropSub(role as any, endpoint);
      return json({ ok: true });
    }

    case 'confirm': {
      if (!ownerOnly()) return json({ error: 'forbidden' }, 403);
      const result = await confirmWeek();
      return json({ ok: true, ...result, ...(await buildState(role)) });
    }

    case 'unconfirm': {
      if (!ownerOnly()) return json({ error: 'forbidden' }, 403);
      await unconfirmWeek();
      return json({ ok: true, ...(await buildState(role)) });
    }

    case 'settings': {
      if (!ownerOnly()) return json({ error: 'forbidden' }, 403);
      if (req.method !== 'POST') return json(await getSettings());

      const { patch, error } = validateSettingsPatch(body as Record<string, unknown>);
      if (error) return json({ error }, 400);
      return json({ ok: true, settings: await saveSettings(patch!) });
    }

    case 'nudge': {
      // Partner-initiated. Rate-limited to one an hour so it stays a nudge.
      if (role !== 'partner') return json({ error: 'forbidden' }, 403);
      const last = await getFlag('manual_nudge');
      const since = Date.now() - last;
      if (since < NUDGE_COOLDOWN_MS) {
        return json({ error: 'rate_limited', retryInMinutes: Math.ceil((NUDGE_COOLDOWN_MS - since) / 60_000) }, 429);
      }
      const settings = await getSettings();
      const weekKey = weekKeyFor(new Date(), settings.timezone, Number(settings.grace_days));
      const week = await getWeek(weekKey);
      if (week?.status === 'confirmed') return json({ error: 'already_confirmed' }, 409);

      await setFlag('manual_nudge', Date.now());
      const delivered = await sendTo('owner', {
        tag: `timesheet-${weekKey}`,
        renotify: true,
        title: `A nudge from ${settings.partner_name}`,
        body: cleanNudgeMessage((body as any).message),
        urgency: 'high',
        requireInteraction: true,
        stage: 'manual',
        weekKey,
        url: settings.timesheet_url || '/',
      });
      return json({ ok: true, delivered });
    }

    case 'plan': {
      if (!ownerOnly()) return json({ error: 'forbidden' }, 403);
      const raw = (body as any).at;
      const result = await setPlan(raw === null || raw === undefined ? null : Number(raw));
      if ('error' in result) return json(result, 409);
      return json({ ok: true, ...(await buildState(role)) });
    }

    case 'highfive': {
      if (role !== 'partner') return json({ error: 'forbidden' }, 403);
      const result = await sendHighFive((body as any).message);
      if ('error' in result) return json(result, 409);
      return json({ ...result, ...(await buildState(role)) });
    }

    case 'history': {
      const year = parseYear(new URL(req.url).searchParams.get('year'));
      if (!year) return json({ error: 'bad_year' }, 400);
      return json(await yearHistory(year));
    }

    case 'test-push': {
      const delivered = await sendTo(role as any, {
        tag: 'test',
        title: 'Test notification',
        body: 'If you can see this, delivery works. This is what Friday will feel like.',
        urgency: 'normal',
        url: '/',
      });
      return json({ ok: true, delivered, configured: pushConfigured() });
    }

    case 'stakes': {
      return json(await getStakes());
    }

    case 'tick': {
      if (!ownerOnly()) return json({ error: 'forbidden' }, 403);
      return json(await runTick());
    }

    // Fire any rung of the ladder on demand, without touching week state.
    // The only honest way to judge whether Friday is too gentle or too brutal
    // is to feel the actual notification on an actual phone.
    case 'preview': {
      if (!ownerOnly()) return json({ error: 'forbidden' }, 403);
      const id = String((body as any).stage || 'evening');
      const stage = PREVIEWABLE.find((s: any) => s.id === id);
      if (!stage) return json({ error: 'unknown_stage', id }, 400);

      const settings = await getSettings();
      const delivered = await sendTo('owner', {
        tag: 'preview',
        renotify: true,
        title: `[preview] ${(stage as any).title}`,
        body: (stage as any).body,
        urgency: (stage as any).urgency,
        requireInteraction: (stage as any).requireInteraction,
        stage: (stage as any).id,
        url: settings.timesheet_url || '/',
      });
      return json({ ok: true, delivered, stage: id });
    }

    case 'reset': {
      if (!ownerOnly()) return json({ error: 'forbidden' }, 403);
      if ((body as any).confirm !== 'RESET') return json({ error: 'confirm_required' }, 400);
      const removed = await clearHistory();
      return json({ ok: true, removed, ...(await buildState(role)) });
    }

    default: {
      // /api/stakes/<week>/settle
      const m = route.match(/^stakes\/([\d-]+)\/settle$/);
      if (m && req.method === 'POST') {
        await settleStake(m[1], Boolean((body as any).waive));
        return json({ ok: true, ...(await buildState(role)) });
      }
      // /api/weeks/<week>/holiday -- turn a past miss into a day off.
      const h = route.match(/^weeks\/([\d-]+)\/holiday$/);
      if (h && req.method === 'POST') {
        if (!ownerOnly()) return json({ error: 'forbidden' }, 403);
        if (!WEEK_KEY.test(h[1])) return json({ error: 'bad_week' }, 400);
        const result = await markWeekHoliday(h[1]);
        if ('error' in result) return json(result, result.error === 'not_found' ? 404 : 409);
        return json({ ok: true, ...(await buildState(role)) });
      }
      return json({ error: 'not_found', route }, 404);
    }
  }
};

export const config: Config = {
  path: '/api/*',
};
