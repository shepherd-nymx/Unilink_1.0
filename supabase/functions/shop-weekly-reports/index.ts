import { createClient } from 'npm:@supabase/supabase-js@2.58.0';
import webPush from 'npm:web-push@3.6.7';
import { createECDH, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { renderReport, reportDate, type ReportOrder, type ReportProduct } from './report.ts';

type Report = {
  shop_id: string;
  week_start: string;
  email_payload: Email | null;
};
type Email = { from: string; to: string[]; reply_to: string; subject: string; html: string; text: string };
type Device = { token: string; platform: string };
const pushPayload = {
  title: 'Your UniLink shop report is ready',
  body: 'Check your email for weekly sales, stock and delivery insights.',
  data: { type: 'shop_weekly_report' },
};
const json = (body: unknown, status = 200) => Response.json(body, { status });
const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

const rows = async <T>(read: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> => {
  const result: T[] = [];
  for (let from = 0;; from += 500) {
    const { data, error } = await read(from, from + 499);
    if (error) throw error;
    const page = data as T[];
    result.push(...page);
    if (page.length < 500) return result;
  }
};

function vapidDetails(seed: string) {
  const privateKey = Buffer.from(seed, 'hex');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(privateKey);
  return {
    subject: 'mailto:unilinkbase@gmail.com',
    privateKey: privateKey.toString('base64url'),
    publicKey: ecdh.getPublicKey().toString('base64url'),
  };
}

async function prepareEmail(report: Report): Promise<Email> {
  const { data: shop, error } = await client.from('shops')
    .select('name,contact_email,latitude,longitude').eq('id', report.shop_id).eq('status', 'active').single();
  if (error) throw error;
  const email = shop.contact_email?.trim();
  if (!email || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email)) throw Error('Invalid shop contact email');
  if (report.email_payload?.to[0] === email) return report.email_payload;
  if (report.email_payload) throw Error('Shop contact changed after delivery was attempted');

  const delivered = (offset: number) => rows<ReportOrder>((from, to) => client.from('shop_orders')
    .select('customer_id,total_amount,delivery_fee,ecocash_fee_amount,delivery_latitude,delivery_longitude,products')
    .eq('shop_id', report.shop_id).eq('status', 'delivered')
    .gte('delivered_at', reportDate(report.week_start, offset).toISOString())
    .lt('delivered_at', reportDate(report.week_start, offset + 7).toISOString()).order('id').range(from, to));
  const [orders, previous, products] = await Promise.all([
    delivered(0), delivered(-7),
    rows<ReportProduct>((from, to) => client.from('shop_products').select('id,name,stock,category')
      .eq('shop_id', report.shop_id).order('id').range(from, to)),
  ]);
  const payload = {
    from: `UniLink <${Deno.env.get('RESEND_FROM_EMAIL') || 'no-reply@unilinkbase.com'}>`,
    to: [email], reply_to: 'unilinkbase@gmail.com',
    ...renderReport(shop, report.week_start, orders, previous, products),
  };
  const { error: saveError } = await client.from('shop_weekly_reports').update({ email_payload: payload })
    .eq('shop_id', report.shop_id).eq('week_start', report.week_start);
  if (saveError) throw saveError;
  return payload;
}

async function sendEmail(report: Report, apiKey: string) {
  const payload = await prepareEmail(report);
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json',
      'Idempotency-Key': `shop-weekly/${report.shop_id}/${report.week_start}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
  const result = await response.json();
  if (!response.ok || typeof result.id !== 'string') throw Error(`Resend HTTP ${response.status}`);
  const { error } = await client.from('shop_weekly_reports')
    .update({ email_sent_at: new Date().toISOString(), email_provider_id: result.id, email_payload: null })
    .eq('shop_id', report.shop_id).eq('week_start', report.week_start);
  if (error) throw error;
}

function allowedPushEndpoint(endpoint: string) {
  const url = new URL(endpoint);
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && (
    url.hostname === 'fcm.googleapis.com' ||
    ['push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'].some(
      host => url.hostname === host || url.hostname.endsWith('.' + host),
    )
  );
}

async function sendDevice(device: Device, vapid: ReturnType<typeof vapidDetails>) {
  if (device.platform === 'web') {
    const subscription = JSON.parse(device.token);
    if (!allowedPushEndpoint(subscription.endpoint)) return false;
    const request = webPush.generateRequestDetails(subscription, JSON.stringify(pushPayload), {
      vapidDetails: vapid, urgency: 'high', TTL: 86_400,
    });
    const response = await fetch(request.endpoint, {
      method: 'POST', headers: request.headers, body: new Uint8Array(request.body),
      redirect: 'error', signal: AbortSignal.timeout(6000),
    });
    await response.body?.cancel();
    return response.ok;
  }
  if (!/^(ExponentPushToken|ExpoPushToken)\[[\w-]+\]$/.test(device.token)) return false;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = Deno.env.get('EXPO_ACCESS_TOKEN');
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST', headers, signal: AbortSignal.timeout(6000),
    body: JSON.stringify({ ...pushPayload, to: device.token, channelId: 'default', sound: 'default', priority: 'high' }),
  });
  return response.ok && (await response.json()).data?.status === 'ok';
}

async function sendPendingPush(vapid: ReturnType<typeof vapidDetails>) {
  const { data, error } = await client.from('shop_weekly_reports').select('shop_id,week_start,shops!inner(status)')
    .eq('shops.status', 'active').is('push_attempted_at', null)
    .gte('email_sent_at', new Date(Date.now() - 86_400_000).toISOString()).limit(10);
  if (error) throw error;
  for (const { shop_id, week_start } of data ?? []) {
    const { data: devices, error: deviceError } = await client.from('shop_report_devices')
      .select('token,platform').eq('shop_id', shop_id).limit(20);
    if (deviceError) throw deviceError;
    const reportRow = () => client.from('shop_weekly_reports').update({ push_attempted_at: new Date().toISOString() })
      .eq('shop_id', shop_id).eq('week_start', week_start).is('push_attempted_at', null).select('shop_id');
    // Expo and Web Push have no request idempotency. Claim the push before calling either provider.
    const { data: claimed, error: claimError } = await reportRow();
    if (claimError) throw claimError;
    if (!claimed?.length) continue;
    const results = await Promise.allSettled((devices ?? []).map(device => sendDevice(device, vapid)));
    const { error: saveError } = await client.from('shop_weekly_reports').update({
      push_accepted: results.filter(result => result.status === 'fulfilled' && result.value).length,
    }).eq('shop_id', shop_id).eq('week_start', week_start);
    if (saveError) throw saveError;
  }
}

Deno.serve(async (request: Request) => {
  if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    const { data: secrets, error } = await client.rpc('shop_report_worker_secrets').single();
    if (error || !secrets?.worker_secret || !secrets.vapid_seed) throw Error('Worker configuration unavailable');
    if (request.method === 'GET') {
      return Response.json({ publicKey: vapidDetails(secrets.vapid_seed).publicKey }, {
        headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600' },
      });
    }
    const expected = Buffer.from(secrets.worker_secret);
    const presented = Buffer.from(request.headers.get('x-shop-report-secret') || '');
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) return json({ error: 'Unauthorized' }, 401);
    const apiKey = Deno.env.get('RESEND_API_KEY');
    const vapid = vapidDetails(secrets.vapid_seed);
    if (new URL(request.url).searchParams.get('dry_run') === 'true') {
      return json({ dry_run: true, email_configured: !!apiKey, web_push_configured: !!vapid.publicKey });
    }
    if (!apiKey) return json({ error: 'Email provider not configured' }, 503);
    const { data: reports, error: claimError } = await client.rpc('claim_shop_weekly_reports');
    if (claimError) throw claimError;
    let sent = 0, failed = 0;
    for (const report of (reports ?? []) as Report[]) {
      try {
        await sendEmail(report, apiKey);
        sent++;
      } catch (error) {
        console.error('Shop weekly email failed', report.shop_id, report.week_start, error instanceof Error ? error.message : 'Database request failed');
        failed++;
      }
      await new Promise(resolve => setTimeout(resolve, 550));
    }
    await sendPendingPush(vapid);
    return json({ sent, failed });
  } catch (error) {
    console.error('Shop weekly worker failed', error instanceof Error ? error.message : 'Database request failed');
    return json({ error: 'Weekly shop report processing failed' }, 500);
  }
});
