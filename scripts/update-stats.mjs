// Refreshes data/handle_stats.json and data/dept_pages.json from the public X and Facebook pages.
// Run by .github/workflows/update-stats.yml (weekly) or by hand: node scripts/update-stats.mjs
import fs from 'node:fs';
import {chromium} from 'playwright';

const SHEET_ID = process.env.SHEET_ID || '1bcmMuP-yzm1y7tSlR19b3SGx3Upxko0pu6J-L0IFY6I';
const SHEET_TAB = process.env.SHEET_TAB || 'Divisions';
// Optional: a CSV link of the division list (repository secret DIVISIONS_CSV_URL).
const SHEET_CSV_URL = process.env.DIVISIONS_CSV_URL ||
  `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&headers=1&sheet=${encodeURIComponent(SHEET_TAB)}`;

const DEPT = [
  {Order: 1, Platform: 'Facebook', Name: 'Bihar State Power Holding Company Limited', Handle: '/BiharEnergy', URL: 'https://www.facebook.com/BiharEnergy'},
  {Order: 2, Platform: 'Facebook', Name: 'Energy Department, Bihar', Handle: '/BiharEnergyDept', URL: 'https://www.facebook.com/BiharEnergyDept'},
  {Order: 3, Platform: 'X', Name: 'Energy Department Govt. of Bihar', Handle: '@EnergyBihar', URL: 'https://x.com/EnergyBihar'},
  {Order: 4, Platform: 'X', Name: 'Bihar State Power Holding Company Limited', Handle: '@BiharEnergy', URL: 'https://x.com/BiharEnergy'},
  {Order: 5, Platform: 'X', Name: 'North Bihar Power Distribution Company Limited', Handle: '@SEVA_NBPDCL', URL: 'https://x.com/SEVA_NBPDCL'},
  {Order: 6, Platform: 'X', Name: 'South Bihar Power Distribution Company Limited', Handle: '@SEVA_SBPDCL', URL: 'https://x.com/SEVA_SBPDCL'},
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
  let m = s.match(/^(\d+)\s*([mhdw])(?![a-z])/);
  if (m) {
    const ms = {m: 6e4, h: 36e5, d: 864e5, w: 6048e5}[m[2]] * Number(m[1]);
    return new Date(now.getTime() - ms).toISOString().slice(0, 10);
  }
  if (/^yesterday/i.test(s)) return new Date(now.getTime() - 864e5).toISOString().slice(0, 10);
  const full = s.match(/([A-Z][a-z]+) (\d{1,2}), (\d{4})/);
  if (full && MONTHS.includes(full[1])) return new Date(Date.UTC(Number(full[3]), MONTHS.indexOf(full[1]), Number(full[2]))).toISOString().slice(0, 10);
  m = s.match(/^([A-Z][a-z]+) (\d{1,2})(?:,? (\d{4}))?/);
  if (m && MONTHS.includes(m[1])) {
    const mi = MONTHS.indexOf(m[1]);
    let day = Number(m[2]);
    const dim = new Date(Date.UTC(2024, mi + 1, 0)).getUTCDate();
    if (day > dim || day < 1) day = Number(m[2][0]); // "October 77w" = "October 7" + "7w"
    if (!day) return null;
    let y = m[3] ? Number(m[3]) : now.getUTCFullYear();
    let d = new Date(Date.UTC(y, mi, day));
    if (!m[3] && d > now) d = new Date(Date.UTC(y - 1, mi, day));
    return d.toISOString().slice(0, 10);
  }
  return null;
}
const stamp = () => { const n = istNow(); return `${n.getUTCDate()} ${MONTHS[n.getUTCMonth()].slice(0, 3)} ${n.getUTCFullYear()}, ${String(n.getUTCHours()).padStart(2, '0')}:${String(n.getUTCMinutes()).padStart(2, '0')} IST`; };

// Facebook page address the Page Plugin can use (share links resolve to /people/<name>/<id>/)
export function fbCanonical(u) {
  if (!u) return null;
  let m = u.match(/profile\.php\?id=(\d+)/); if (m) return 'https://www.facebook.com/' + m[1];
  m = u.match(/\/people\/[^/]+\/(\d+)/); if (m) return 'https://www.facebook.com/' + m[1];
  if (/\/share\//.test(u) || /pfbid/.test(u)) return null;
  return u.split('?')[0].replace('://m.', '://www.').replace(/\/+$/, '');
}

// Reads the visible post blocks and returns the newest one: date, short text, link, picture.
export function cleanPostText(raw) {
  const skip = /^(All reactions:?|Like|Comment|Share|See more|See less|Shared with Public|AI content|Follow|·|\d+|\d+[mhdw]|Most relevant|View more comments|Write a comment.*|Author|Top fan)$/i;
  const lines = String(raw || '').split('\n').map((l) => l.trim()).filter(Boolean);
  let start = lines.findIndex((l) => /Shared with Public|·\s*Shared with/i.test(l));
  start = start >= 0 ? start + 1 : Math.min(2, lines.length);
  const out = [];
  for (const l of lines.slice(start)) {
    if (/^All reactions:?$/i.test(l) || /^Like$/i.test(l)) break;
    if (skip.test(l) || /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), /.test(l)) continue;
    out.push(l.replace(/…\s*$/, ''));
  }
  return tidyPost(out.join(' '));
}
const MONTH_RE = '(?:January|February|March|April|May|June|July|August|September|October|November|December)';
export function tidyPost(s) {
  let t = String(s || '').replace(/\s+/g, ' ').trim();
  const vb = t.match(/^(.*?)\s*Accounts with a verified badge/i);
  if (vb) {
    const who = vb[1].replace(/^[.·•\s]+/, '').trim().slice(0, 60);
    let rest = /Accounts with a verified badge.*?Meta technologies/i.test(t)
      ? t.replace(/^.*?Accounts with a verified badge.*?Meta technologies\.?\s*/i, '')
      : /Accounts with a verified badge.*?notable (?:people|persons or brands)\b/i.test(t) ? t.replace(/^.*?notable (?:people|persons or brands)\b(?:\s+across Meta(?: technologies)?)?\.?\s*/i, '') : '';
    t = (who ? 'Shared from ' + who + (rest ? ': ' : '') : '') + rest;
  }
  t = t.replace(/\b\d{1,2}:\d{2}\s*\/\s*\d{1,2}:\d{2}\b/g, ' ');
  t = t.replace(/…?\s*See (more|less)\b/gi, ' ').replace(/\s\+\d+\b/g, ' ');
  const lead = new RegExp('^(?:[.·•\\s]+|\\d+\\s*(?:mins?|minutes?|hrs?|hours?|days?|weeks?)\\s+ago\\b|' + MONTH_RE + ' \\d{1,2}(?:, \\d{4})?(?: at \\d{1,2}:\\d{2}\\s?[AP]M)?|Shared with Public)\\s*', 'i');
  for (let i = 0; i < 6; i++) { const u = t.replace(lead, ''); if (u === t) break; t = u; }
  t = t.replace(/\s+/g, ' ').trim();
  if (t.replace(/[^\p{L}\p{N}]/gu, '').length < 4) return '';
  return t.length > 280 ? t.slice(0, 277).replace(/\s+\S*$/, '') + '…' : t;
}
function cleanLink(href) {
  try {
    const u = new URL(href);
    ['__cft__[0]', '__tn__', 'rdid', 'share_url', 'mibextid'].forEach((k) => u.searchParams.delete(k));
    return u.toString();
  } catch (e) { return null; }
}
async function readNewestPost(p) {
  const posts = await p.evaluate(() => {
    const arts = [...document.querySelectorAll('[role="article"]')].filter((a) => !a.parentElement.closest('[role="article"]')).slice(0, 4);
    return arts.map((a) => ({
      text: a.innerText || '',
      links: [...a.querySelectorAll('a[href]')].map((x) => ({href: x.href, text: (x.innerText || '').trim()})),
      imgs: [...a.querySelectorAll('img')].map((i) => ({src: i.currentSrc || i.src, w: i.naturalWidth || i.width})).filter((i) => /scontent|fbcdn/.test(i.src) && i.w >= 150)
    }));
  }).catch(() => []);
  let best = null;
  for (const a of posts) {
    const postLink = a.links.find((l) => /story_fbid|\/posts\/|\/reel\/|\/videos\/|\/permalink/.test(l.href));
    const date = postDate((a.text.match(/(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [A-Z][a-z]+ \d{1,2}, \d{4}/) || [])[0] || '') ||
                 (postLink ? postDate(postLink.text) : null);
    if (!date) continue;
    const cand = {date, text: cleanPostText(a.text), url: postLink ? cleanLink(postLink.href) : null, image: a.imgs.length ? a.imgs[0].src : null};
    if (!best || cand.date > best.date) best = cand;
  }
  return best;
}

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
        const whens = await p.locator('a[href*="story_fbid"], a[href*="/posts/"], a[href*="/reel/"], a[href*="/videos/"]').allInnerTexts().catch(() => []);
        const post = await readNewestPost(p);
        const dates = whens.map((w) => postDate(w)).concat(post ? [post.date] : []).filter(Boolean).sort();
        const lastPost = dates.length ? dates[dates.length - 1] : null;
        return {status: 'Public page', name: name || desc.split('.')[0], followers: num(fm[1]), followersShown: fm[1], lastPost, post: post && post.date === lastPost ? post : null, page: fbCanonical(p.url())};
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
  if (!res.ok || /^\s*</.test(text)) throw new Error('Could not read the division list. Check its sharing, or set the DIVISIONS_CSV_URL secret.');
  const divisions = parseCSV(text).filter((r) => r['Division']);
  console.log(`Divisions: ${divisions.length}`);

  // Previous values, kept when a page can't be read this time (X often blocks visits from GitHub's servers).
  const prevRows = fs.existsSync('data/handle_stats.json') ? JSON.parse(fs.readFileSync('data/handle_stats.json', 'utf8')).rows || [] : [];
  const prevDept = fs.existsSync('data/dept_pages.json') ? JSON.parse(fs.readFileSync('data/dept_pages.json', 'utf8')).rows || [] : [];
  const prevOf = (d) => prevRows.find((p) => p.Discom === d['Discom'] && p.Division === d['Division']) || {};
  let xFails = 0, xReads = 0, fbReads = 0;
  const today = istNow().toISOString().slice(0, 10);
  const KEEP_DAYS = 56; // Facebook sometimes shows GitHub's servers a login wall for a public page
  const recent = (iso) => !!iso && (Date.parse(today) - Date.parse(iso)) / 864e5 <= KEEP_DAYS;
  const blocked = (s) => s === 'Could not read' || s === 'Login wall' || s === 'Not available'; const xBlocked = () => xReads === 0 && xFails >= 5;

  const browser = await chromium.launch();
  const ctx = await browser.newContext({locale: 'en-US', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', viewport: {width: 1280, height: 900}});

  const rows = [];
  for (const d of divisions) {
    const xu = (d['X (Twitter) Page'] || '').split('?')[0];
    const fu = d['Facebook Page'] || '';
    if (!/^https?:\/\//.test(xu) && !/^https?:\/\//.test(fu)) continue;
    const r = {Discom: d['Discom'], Division: d['Division'], 'X Handle': null, 'X Status': null, 'X Followers': null, 'X Following': null, 'X Joined': null, 'FB Name': null, 'FB Status': null, 'FB Followers': null, 'FB Last Post': null, 'FB Seen': null, 'FB Page': null, 'FB Post Text': null, 'FB Post URL': null, 'FB Post Image': null};
    if (/^https?:\/\//.test(xu)) {
      r['X Handle'] = '@' + xu.replace(/\/+$/, '').split('/').pop();
      const x = xBlocked() ? {status: 'Could not read'} : await readX(ctx, xu);
      if (x.status === 'Could not read') {
        xFails++;
        const p = prevOf(d);
        if (p['X Handle'] && p['X Handle'].toLowerCase() === r['X Handle'].toLowerCase() && p['X Status'])
          Object.assign(r, {'X Status': p['X Status'], 'X Followers': p['X Followers'] ?? null, 'X Following': p['X Following'] ?? null, 'X Joined': p['X Joined'] ?? null});
      } else {
        xReads++;
        Object.assign(r, {'X Status': x.status, 'X Followers': x.followers ?? null, 'X Following': x.following ?? null, 'X Joined': x.joined ?? null});
      }
    }
    if (/^https?:\/\//.test(fu)) {
      const f = await readFB(ctx, fu);
      if (f.status !== 'Could not read') fbReads++;
      const p = prevOf(d);
      const keepPublic = blocked(f.status) && p['FB Status'] === 'Public page' && recent(p['FB Seen'] || today);
      if (keepPublic || (f.status === 'Could not read' && p['FB Status'])) {
        Object.assign(r, {'FB Name': p['FB Name'] ?? null, 'FB Status': p['FB Status'], 'FB Followers': p['FB Followers'] ?? null, 'FB Last Post': p['FB Last Post'] ?? null, 'FB Seen': p['FB Seen'] ?? null, 'FB Page': p['FB Page'] ?? fbCanonical(fu), 'FB Post Text': p['FB Post Text'] ?? null, 'FB Post URL': p['FB Post URL'] ?? null, 'FB Post Image': p['FB Post Image'] ?? null});
      } else {
        let lastPost = f.lastPost ?? null;
        if (f.status === 'Public page' && p['FB Last Post'] && (!lastPost || p['FB Last Post'] > lastPost)) lastPost = p['FB Last Post'];
        const page = f.page || (f.status === 'Public page' || f.status === 'Login wall' ? (fbCanonical(fu) || p['FB Page'] || null) : null);
        const fresh = f.post && f.post.date === lastPost;
        const keepOld = !fresh && p['FB Last Post'] === lastPost;
        Object.assign(r, {'FB Name': f.name ?? null, 'FB Status': f.status, 'FB Followers': f.followers ?? null, 'FB Last Post': lastPost, 'FB Seen': f.status === 'Public page' ? today : null, 'FB Page': page,
          'FB Post Text': fresh ? (f.post.text || null) : keepOld ? (p['FB Post Text'] ?? null) : null,
          'FB Post URL': fresh ? (f.post.url || null) : keepOld ? (p['FB Post URL'] ?? null) : null,
          'FB Post Image': fresh ? (f.post.image || null) : keepOld ? (p['FB Post Image'] ?? null) : null});
      }
    }
    console.log(r.Division, '|', r['X Status'], r['X Followers'], '|', r['FB Status'], r['FB Followers'], r['FB Last Post']);
    rows.push(r);
  }

  const dept = [];
  for (const d of DEPT) {
    const v = d.Platform === 'X' ? await readX(ctx, d.URL) : await readFB(ctx, d.URL);
    const p = prevDept.find((q) => q.URL === d.URL);
    const good = (s) => s === 'Public page' || s === 'Active';
    if (p && (v.status === 'Could not read' || (blocked(v.status) && good(p.Status) && (p.Manual || recent(p.Seen || today))))) { dept.push({...p, Order: d.Order}); continue; }
    let lp = v.lastPost ?? null;
    if (p && p['Last Post'] && good(v.status) && (!lp || p['Last Post'] > lp)) lp = p['Last Post'];
    const vf = v.post && v.post.date === lp;
    const vk = !vf && p && p['Last Post'] === lp;
    dept.push({...d, Name: v.name || d.Name, Status: v.status, Followers: v.followers ?? null, 'Followers Shown': v.followersShown ?? null, Following: v.following ?? null, 'Last Post': lp, Seen: good(v.status) ? today : null,
      'Post Text': vf ? (v.post.text || null) : vk ? (p['Post Text'] ?? null) : null,
      'Post URL': vf ? (v.post.url || null) : vk ? (p['Post URL'] ?? null) : null,
      'Post Image': vf ? (v.post.image || null) : vk ? (p['Post Image'] ?? null) : null});
  }
  await browser.close();

  // Safety: if most pages failed (e.g. X or Facebook blocked the runner), keep the previous files.
  const fbLinks = rows.filter((r) => r['FB Status'] != null).length;
  const okCount = fbReads + xReads;
  console.log(`X pages read this run: ${xReads}${xReads === 0 ? ' (X blocked the runner; last saved X numbers kept)' : ''}`);
  if (fbReads < fbLinks * 0.5) throw new Error(`Only ${fbReads} of ${fbLinks} Facebook pages could be read; previous data kept.`);
  console.log(`Facebook pages read this run: ${fbReads} of ${fbLinks}; total pages read: ${okCount}`);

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
