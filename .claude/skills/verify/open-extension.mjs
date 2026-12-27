// open-extension.mjs: open an unpacked Chrome extension in a throw-away profile and try to break its pages.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
// Print a message and stop with exit code 2 (bad input or missing tool).
const die = (m) => { console.error(`${m}\nUsage: node open-extension.mjs <extension-dir> <page.html>[,<page2.html>] [--seed 1,2,3] [--steps 40] [--drive file.mjs]`); process.exit(2); };
const args = process.argv.slice(2);
// Remove "--name value" from args and return the value.
const take = (name, fallback) => {
  const i = args.indexOf(name), v = args[i + 1];
  if (i < 0) return fallback;
  if (v === undefined || v.startsWith('--')) die(`Missing value for ${name}`);
  return args.splice(i, 2)[1];
};
const seeds = take('--seed', '1,2,3').split(',').map((s) => (s.trim() ? Number(s) : NaN));
const steps = Number(take('--steps', '40'));
const drive = take('--drive', '');
if (seeds.some((n) => !Number.isInteger(n)) || !Number.isInteger(steps) || steps < 1) die('Bad --seed or --steps');
if (args.length !== 2 || args.some((a) => a.startsWith('--'))) die('Expected <extension-dir> and <pages>');
const dir = existsSync(args[0]) ? realpathSync(args[0]) : path.resolve(args[0]);
const pages = args[1].split(',').map((p) => p.trim().replace(/^\/+/, '')).filter(Boolean);
if (!pages.length || !existsSync(path.join(dir, 'manifest.json')) || (drive && !existsSync(drive))) die('Need a page, a manifest.json in the folder, and an existing --drive file');
// Find Playwright in the current project.
const req = createRequire(path.join(process.cwd(), 'package.json'));
let pw;
for (const name of ['playwright', '@playwright/test']) { try { pw = req(name); break; } catch {} }
if (!pw?.chromium) die('Playwright not found in this project. Run: npm i -D playwright');
const out = path.resolve('test-results/verify-extension');
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const found = new Set(), add = (t) => found.add(String(t).replace(/\s+/g, ' ').slice(0, 300));
// Small deterministic random generator (mulberry32). Math.random is never used.
const prng = (a) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const SEL = 'button, a[href]:not([href^="http" i]), [role=tab], input, select, textarea, summary';
const SKIP = /sign out|log out|đăng xuất/i;
const VALUES = ['', '   ', '-1', '9'.repeat(12), 'a'.repeat(2000), '😀 <b>x</b>', `Trần Thị "Ánh" O'Hara"; --`];
const profile = mkdtempSync(path.join(tmpdir(), 'ext-profile-')), exe = '/opt/pw-browsers/chromium';
const launch = { headless: true, args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`, `--host-resolver-rules=MAP * ~NOTFOUND${drive ? ' , EXCLUDE 127.0.0.1' : ''}`] };
if (existsSync(exe)) launch.executablePath = exe; else launch.channel = 'chromium';
let context;
try {
  context = await pw.chromium.launchPersistentContext(profile, launch);
  // Chrome makes the id from the manifest key, or from the folder when there is none; an extension without a background worker has one too.
  const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const digest = createHash('sha256').update(manifest.key ? Buffer.from(manifest.key, 'base64') : dir).digest('hex').slice(0, 32);
  const base = `chrome-extension://${digest.replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)))}/`;
  const worker = manifest.background?.service_worker ? context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 }) : undefined;
  context.on('page', (p) => p.on('pageerror', (e) => add(`pageerror (${p.url()}): ${e.message}`))); // also tabs the extension opens itself
  // Open a new page with viewport, colour scheme, error and dialog handlers set.
  const fresh = async (label, width, scheme = 'light') => {
    const p = await context.newPage();
    await p.setViewportSize({ width, height: 800 }); await p.emulateMedia({ colorScheme: scheme });
    p.on('dialog', (d) => d.dismiss().catch(() => {}));
    return p;
  };
  // Part 1: open every page in three modes and check it.
  const modes = [['w320', 320, 'light', true], ['dark390', 390, 'dark', false], ['w1280', 1280, 'light', false]];
  for (const name of pages) for (const [mode, width, scheme, big] of modes) {
    const page = await fresh(`${name} ${mode}`, width, scheme);
    try {
      await page.goto(base + name); await page.reload();
      if (big) await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
      await page.waitForTimeout(700);
      const r = await page.evaluate(() => ({ text: (document.body?.innerText || '').trim().length, wide: document.documentElement.scrollWidth - innerWidth }));
      if (!r.text) add(`blank: ${name} ${mode} has no visible text in body`);
      if (r.wide > 1) add(`hscroll: ${name} ${mode} scrollWidth is ${r.wide}px over innerWidth`);
      await page.screenshot({ path: path.join(out, `${name.replace(/[^\w.-]+/g, '_')}-${mode}.png`), fullPage: true });
    } catch (e) { add(`open failed: ${name} ${mode}: ${e.message}`); } finally { await page.close().catch(() => {}); }
  }
  // Part 2: one random walk per seed at 390 px. Not with --drive: that run may reach a server on 127.0.0.1, and random presses must not write there.
  for (const seed of drive ? [] : seeds) {
    const rnd = prng(seed), pick = (a) => a[Math.floor(rnd() * a.length)];
    const page = await fresh(`seed ${seed}`, 390);
    // List the visible elements we may press, with what we need to act on them.
    const list = async () => (await page.locator(SEL).evaluateAll((els) => els.map((e, i) => {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      return { i, tag: e.tagName, opts: e.options ? e.options.length : 0, label: [e.innerText, e.getAttribute('aria-label'), e.value, e.title].join(' '),
        show: r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none',
        fill: e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|file|image|color|range|hidden)$/.test(e.type)) };
    }))).filter((t) => t.show && !SKIP.test(t.label));
    try { await page.goto(base + pick(pages)); await page.waitForTimeout(700); } catch (e) { add(`open failed (seed ${seed}): ${e.message}`); }
    let worked = 0, failed = 0;
    for (let s = 0; s < steps && !page.isClosed(); s++) {
      try {
        let items = await list();
        if (!items.length) { await page.waitForTimeout(2000); if (page.isClosed()) break; items = await list(); }
        if (!items.length && !worked) break; // a page that only shows text
        if (!items.length) { add(`dead-end: nothing to press at ${page.url()} (seed ${seed}, step ${s})`); break; }
        const t = pick(items), el = page.locator(SEL).nth(t.i), o = { timeout: 1500 };
        if (t.tag === 'SELECT') await el.selectOption({ index: Math.floor(rnd() * t.opts) }, o);
        else if (t.fill) await el.fill(pick(VALUES), o);
        else for (let n = 1 + Math.floor(rnd() * 2); n > 0; n--) await el.click(o);
        worked++;
      } catch { failed++; } // One press may fail: disabled, or covered by an open menu.
    }
    if (failed > worked) add(`stuck: ${failed} of ${failed + worked} presses did nothing (seed ${seed}); is something covering the page?`);
    if (!page.isClosed()) await page.screenshot({ path: path.join(out, `walk-${seed}.png`), fullPage: true }).catch(() => {});
    await page.close().catch(() => {});
  }
  // Part 3: run the user's own drive script. A throw is a finding.
  if (drive) try {
    const mod = await import(pathToFileURL(path.resolve(drive)).href);
    const page = await fresh('drive', 1280); await page.goto(base + pages[0]);
    await mod.default({ context, worker, web: base, page, out });
  } catch (e) { add(`drive failed: ${e?.message ?? e}`); }
} catch (e) { add(`run failed: ${e.message}`); } finally {
  await context?.close().catch(() => {}); rmSync(profile, { recursive: true, force: true });
}
for (const t of found) console.log(`FOUND ${t}`);
console.log(`${found.size} blocking. Screenshots: ${out}`);
process.exit(found.size ? 1 : 0);
