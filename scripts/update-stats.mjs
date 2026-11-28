// Refreshes data/handle_stats.json and data/dept_pages.json from the public X and Facebook pages.
// Run by .github/workflows/update-stats.yml (weekly) or by hand: node scripts/update-stats.mjs
import fs from 'node:fs';
import {chromium} from 'playwright';

const SHEET_ID = process.env.SHEET_ID || '1bcmMuP-yzm1y7tSlR19b3SGx3Upxko0pu6J-L0IFY6I';
const SHEET_TAB = process.env.SHEET_TAB || 'Divisions';
// Optional: a "Publish to web" CSV link of the Divisions tab, if the sheet itself is not shared publicly.
const SHEET_CSV_URL = process.env.SHEET_CSV_URL ||
  `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(SHEET_TAB)}`;

const DEPT = [
  {Order: 1, Platform: 'Facebook', Name: 'Bihar Energy (BSPHCL)', Handle: '/BiharEnergy', URL: 'https://www.facebook.com/BiharEnergy'},
  {Order: 2, Platform: 'Facebook', Name: 'Energy Department, Bihar', Handle: '/BiharEnergyDept', URL: 'https://www.facebook.com/BiharEnergyDept'},
  {Order: 3, Platform: 'X', Name: 'Energy Department Govt. of Bihar', Handle: '@EnergyBihar', URL: 'https://x.com/EnergyBihar'},
  {Order: 4, Platform: 'X', Name: 'Bihar State Power Holding Company Limited', Handle: '@BiharEnergy', URL: 'https://x.com/BiharEnergy'},
];

// ---------- helpers ----------
export function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift().map((h) => h.trim());
  return rows.filter((r) => r.some((c) => c.trim())).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
export function num(s) {
  if (s == null) return null;
  const m = String(s).replace(/,/g, '').match(/([\d.]+)\s*([KkMm])?/);
  if (!m) return null;
  return Math.round(parseFloat(m[1]) * (m[2] ? (m[2].toUpperCase() === 'K' ? 1e3 : 1e6) : 1));
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function istNow() { return new Date(Date.now() + 5.5 * 3600e3); } // shifted clock: read with getUTC*
export function postDate(txt, now = istNow()) {
  if (!txt) return null;
  const s = txt.trim();
  let m = s.match(/^(\d+)\s*([mhdw])\b/);
  if (m) {
    const ms = {m: 6e4, h: 36e5, d: 864e5, w: 6048e5}[m[2]] * Number(m[1]);
    return new Date(now.getTime() - ms).toISOString().slice(0, 10);
  }
  if (/^yesterday/i.test(s)) return new Date(now.getTime() - 864e5).toISOString().slice(0, 10);
  m = s.match(/^([A-Z][a-z]+) (\d{1,2})(?:,? (\d{4}))?/);
  if (m && MONTHS.includes(m[1])) {
    let y = m[3] ? Number(m[3]) : now.getUTCFullYear();
    let d = new Date(Date.UTC(y, MONTHS.indexOf(m[1]), Number(m[2])));
    if (!m[3] && d > now) d = new Date(Date.UTC(y - 1, MONTHS.indexOf(m[1]), Number(m[2])));
    return d.toISOString().slice(0, 10);
  }
  return null;
}
const stamp = () => { const n = istNow(); return `${n.getUTCDate()} ${MONTHS[n.getUTCMonth()].slice(0, 3)} ${n.getUTCFullYear()}, ${String(n.getUTCHours()).padStart(2, '0')}:${String(n.getUTCMinutes()).padStart(2, '0')} IST`; };

// ---------- page readers ----------
async function readX(ctx, url) {
  const p = await ctx.newPage();
  try {
    await p.goto(url, {waitUntil: 'domcontentloaded', timeout: 45000});
    const ok = await p.waitForSelector('a[href$="/verified_followers"], a[href$="/followers"]', {timeout: 20000}).then(() => true).catch(() => false);
    const body = await p.locator('body').innerText().catch(() => '');
    if (!ok) return {status: /Account suspended/i.test(body) ? 'Suspended' : /doesn.t exist/i.test(body) ? 'Not found' : 'Could not read'};
    const fol = await p.locator('a[href$="/verified_followers"], a[href$="/followers"]').first().innerText();
    const fing = await p.locator('a[href$="/following"]').first().innerText().catch(() => '');
    const desc = await p.locator('meta[property="og:description"]').getAttribute('content').catch(() => '') || '';
    const title = (await p.title()).replace(/ \(@.*$/, '').trim();
    const j = desc.match(/Joined ([A-Z][a-z]{2} \d{4})/);
    return {status: 'Active', followers: num(fol), followersShown: fol.replace(/\s*Followers?/i, '').trim(), following: num(fing), joined: j ? j[1] : null, name: title};
  } catch (e) { return {status: 'Could not read'}; } finally { await p.close(); }
}
async function readFB(ctx, url) {
  const tries = [url];
  if (/^https:\/\/www\.facebook\.com\//.test(url)) tries.push(url.replace('https://www.', 'https://m.'));
  let last = {status: 'Could not read'};
  for (const u of tries) {
    const p = await ctx.newPage();
    try {
      await p.goto(u, {waitUntil: 'domcontentloaded', timeout: 45000});
      await p.waitForTimeout(3500);
      const desc = await p.locator('meta[property="og:description"], meta[name="description"]').first().getAttribute('content').catch(() => null) || '';
      const body = await p.locator('body').innerText().catch(() => '');
      if (/content isn.t available/i.test(body)) { last = {status: 'Not available'}; continue; }
      if (/is on Facebook\. Join Facebook to connect with/i.test(desc)) {
        const name = (await p.locator('h1').first().innerText().catch(() => '')).trim();
        return {status: 'Personal profile', name: name || null};
      }
      const fm = desc.match(/([\d,.]+[KkMm]?) followers?/);
      if (fm) {
        const name = (await p.locator('h1').first().innerText().catch(() => '')).replace(/\s*Verified account\s*$/i, '').trim();
        const when = await p.locator('a[href*="story_fbid"], a[href*="/posts/"]').first().innerText({timeout: 3000}).catch(() => '');
        return {status: 'Public page', name: name || desc.split('.')[0], followers: num(fm[1]), followersShown: fm[1], lastPost: postDate(when)};
      }
      last = {status: /log in|login/i.test(body) ? 'Login wall' : 'Could not read'};
    } catch (e) { last = {status: 'Could not read'}; } finally { await p.close(); }
  }
  return last;
}

// ---------- main ----------
async function main() {
  const res = await fetch(SHEET_CSV_URL + (SHEET_CSV_URL.includes('?') ? '&' : '?') + 't=' + Date.now());
  const text = await res.text();
  if (!res.ok || /^\s*</.test(text)) throw new Error('Could not read the Divisions tab. Share the sheet as "Anyone with the link – Viewer" or set SHEET_CSV_URL.');
  const divisions = parseCSV(text).filter((r) => r['Division']);
  console.log(`Divisions: ${divisions.length}`);

  const browser = await chromium.launch();
  const ctx = await browser.newContext({locale: 'en-US', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', viewport: {width: 1280, height: 900}});

  const rows = [];
  for (const d of divisions) {
    const xu = (d['X (Twitter) Page'] || '').split('?')[0];
    const fu = d['Facebook Page'] || '';
    if (!/^https?:\/\//.test(xu) && !/^https?:\/\//.test(fu)) continue;
    const r = {Discom: d['Discom'], Division: d['Division'], 'X Handle': null, 'X Status': null, 'X Followers': null, 'X Following': null, 'X Joined': null, 'FB Name': null, 'FB Status': null, 'FB Followers': null, 'FB Last Post': null};
    if (/^https?:\/\//.test(xu)) {
      r['X Handle'] = '@' + xu.replace(/\/+$/, '').split('/').pop();
      const x = await readX(ctx, xu);
      Object.assign(r, {'X Status': x.status, 'X Followers': x.followers ?? null, 'X Following': x.following ?? null, 'X Joined': x.joined ?? null});
    }
    if (/^https?:\/\//.test(fu)) {
      const f = await readFB(ctx, fu);
      Object.assign(r, {'FB Name': f.name ?? null, 'FB Status': f.status, 'FB Followers': f.followers ?? null, 'FB Last Post': f.lastPost ?? null});
    }
    console.log(r.Division, '|', r['X Status'], r['X Followers'], '|', r['FB Status'], r['FB Followers'], r['FB Last Post']);
    rows.push(r);
  }

  const dept = [];
  for (const d of DEPT) {
    const v = d.Platform === 'X' ? await readX(ctx, d.URL) : await readFB(ctx, d.URL);
    dept.push({...d, Name: v.name || d.Name, Status: v.status, Followers: v.followers ?? null, 'Followers Shown': v.followersShown ?? null, Following: v.following ?? null, 'Last Post': v.lastPost ?? null});
  }
  await browser.close();

  // Safety: if most pages failed (e.g. X or Facebook blocked the runner), keep the previous files.
  const okCount = rows.filter((r) => r['X Status'] === 'Active' || r['FB Status'] === 'Public page' || r['FB Status'] === 'Personal profile').length;
  if (okCount < rows.length * 0.5) throw new Error(`Only ${okCount} of ${rows.length} divisions could be read; previous data kept.`);

  const checked = stamp();
  fs.mkdirSync('data', {recursive: true});
  fs.writeFileSync('data/handle_stats.json', JSON.stringify({rows, meta: [
    {label: 'Checked on', value: checked},
    {label: 'Method', value: 'Public X and Facebook pages read without login by a scheduled GitHub Action; last-post dates come from the newest post Facebook shows publicly.'}
  ]}, null, 1));
  fs.writeFileSync('data/dept_pages.json', JSON.stringify({rows: dept, meta: [
    {label: 'Checked on', value: checked},
    {label: 'Method', value: 'Public pages read without login. X shows follower counts rounded (e.g. 36.5K).'}
  ]}, null, 1));
  console.log(`Saved ${rows.length} division rows and ${dept.length} department pages (${checked}).`);
}

if (process.argv[1] && process.argv[1].endsWith('update-stats.mjs')) main().catch((e) => { console.error(e.message); process.exit(1); });
