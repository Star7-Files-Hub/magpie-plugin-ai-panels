// Node 22+, playwright-core >= 1.48. Set MAGPIE_CHROMIUM_EXE to Chrome or Edge.
// node compat/verify-checkin.cjs <patched Magpie source directory>
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const executablePath = process.env.MAGPIE_CHROMIUM_EXE;
assert.ok(process.argv[2] && executablePath, 'Set MAGPIE_CHROMIUM_EXE and pass the Magpie source directory');
const gui = path.resolve(process.argv[2], 'internal/gui');
const assets = path.join(gui, 'assets');
const { provPrefsProviders, watchSettingsReads, settingsDrawn, inEditor } = require(path.join(gui, 'tests/reader.cjs'));
const origin = 'http://magpie.test';
const zone = 'Asia/Shanghai';
const sites = { xingchi: '星驰 Xingchi', openminds: 'OpenMinds', omniai: 'OmniAI', qingxiang: '轻享 AI', yonghe: '雍和 AI', ninek: 'NineK' };
const ids = Object.keys(sites);
const users = ['alice@example.test', 'ben@example.test'];
const key = (id, i) => `${id}|${id}#test${i + 1}`;

function fixture(count, suffix) {
  const cards = ids.map(id => id + suffix);
  const providers = provPrefsProviders(cards, Object.fromEntries(cards.map((card, i) => [card, sites[ids[i]]])));
  const cfg = { theme: 'light', lang: 'zh', web: true, checkinAt: '', checkinAtOf: {}, checkinOff: [],
    checkinPlugins: [], pluginCheckins: {}, checkinAccounts: [] };
  for (const [i, id] of ids.entries()) {
    const account = providers.providers[i].account;
    providers.plugins[i].pid = account.builtin = id;
    account.user = users[0];
    account.logins = users.slice(0, count).map((user, n) => ({ agent: cards[i], user, plan: 'Pro', active: !n, on: true }));
    cfg.checkinPlugins.push({ id, name: sites[id], on: false, checkins: [] });
    cfg.pluginCheckins[id] = false;
    cfg.checkinOff.push(key(id, 0));
  }
  const accounts = () => {
    cfg.checkinAccounts = [];
    for (const p of providers.providers) {
      if (!p.account) continue;
      const id = p.account.builtin;
      for (const [n, login] of p.account.logins.entries()) if (login.on) {
        const { user } = login;
        cfg.checkinAccounts.push({ by: 'plugin:' + id, key: key(id, n), user, name: p.accountNames?.[user], on: !cfg.checkinOff.includes(key(id, n)) });
      }
    }
  };
  accounts();
  return { cfg, providers, accounts, writes: [], reads: 0 };
}

async function serve(route, f) {
  const request = route.request();
  const { origin: host, pathname } = new URL(request.url());
  if (host !== origin) return route.abort('blockedbyclient');
  const json = value => route.fulfill({ json: value });
  const script = body => route.fulfill({ contentType: 'text/javascript', body });
  const { cfg, providers } = f;
  if (pathname === '/boot.js') return script('window.bootPrefs={lang:"zh",theme:"light",web:true};');
  if (pathname === '/wails/runtime.js') return script('export const Window={};');
  if (pathname === '/api/state') {
    const { checkinAccounts, checkinPlugins, ...settings } = cfg;
    return json({ agents: [], profiles: [], settings });
  }
  if (pathname === '/api/providers') return json(providers);
  if (pathname === '/api/usage/quotas') return json([]);
  if (pathname === '/api/groups') return json({ groups: [], models: [] });
  if (pathname === '/api/plugins') return json({ plugins: [] });
  if (request.method() === 'POST' && /^\/api\/(settings\/|usage\/checkin-account|login\/off|provider\/accountname)/.test(pathname)) {
    const b = request.postDataJSON();
    f.writes.push([pathname, b]);
    switch (pathname) {
      case '/api/settings/plugin-checkin':
        cfg.checkinPlugins.find(p => p.id === b.provider).on = cfg.pluginCheckins[b.provider] = b.on;
        break;
      case '/api/settings/checkin-account':
        cfg.checkinOff = cfg.checkinOff.filter(k => k !== b.key);
        if (!b.on) cfg.checkinOff.push(b.key);
        f.accounts();
        break;
      case '/api/settings/checkin-at': cfg.checkinAtOf[b.by] = b.at; break;
      case '/api/usage/checkin-account': return json({ by: b.by, outcome: 'claimed', asked: true, credit: 50 });
      case '/api/login/off':
      case '/api/provider/accountname': {
        const p = providers.providers.find(p => p.id === (b.agent || b.id));
        if (b.account) p.accountNames = { [b.account]: b.alias };
        else p.account.logins.find(l => l.user === b.user).on = false;
        f.accounts();
        return json(providers);
      }
      default: return route.abort('blockedbyclient');
    }
    return json(cfg);
  }
  if (pathname === '/api/settings') {
    if (++f.reads === f.hold?.id) {
      const snapshot = structuredClone(cfg);
      await f.hold.promise;
      return json(snapshot);
    }
    return json(cfg);
  }
  if (pathname.startsWith('/api/')) return json({});
  const file = path.join(assets, pathname === '/' ? 'index.html' : pathname);
  if (!file.startsWith(assets + path.sep)) return route.abort('blockedbyclient');
  try { await fs.access(file); } catch { return route.fulfill({ status: 404, body: '' }); }
  return route.fulfill({ path: file });
}

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'magpie-checkin-'));
  console.log(output);
  const browser = await chromium.launch({ executablePath, headless: true,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'] });
  const passed = [], errors = [];
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block', offline: true, reducedMotion: 'reduce',
      locale: 'zh-CN', timezoneId: zone, viewport: { width: 1100, height: 1050 } });
    let f;
    await ctx.route('**/*', route => serve(route, f));
    await ctx.routeWebSocket('**/*', socket => socket.close());
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(8000);
    await watchSettingsReads(page);
    const group = page.locator('.editor .prov-prefs .ci-plugin:visible');
    const accounts = group.locator('.ci-acct:visible');
    const manual = group.locator('.ci-now-go');
    const clock = group.locator('.ci-own-at input.at');
    const master = group.locator(':scope > .row:first-child');
    const chosen = locator => locator.locator('[aria-pressed=true]').getAttribute('data-seg');
    async function open(card) {
      await page.goto(`${origin}/?view=providers&edit=${card}`);
      const advanced = page.locator('.editor details.advanced');
      if (!await advanced.evaluate(el => el.open)) await advanced.locator(':scope > summary').click();
      await manual.waitFor();
      await settingsDrawn(page);
    }
    async function write(endpoint, body, action) {
      const url = origin + '/api/' + endpoint;
      const response = page.waitForResponse(r => r.url() === url && r.request().method() === 'POST');
      const [r] = await Promise.all([response, action()]);
      assert.ok(r.ok());
      await r.finished();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.deepEqual(f.writes.splice(0), [['/api/' + endpoint, body]]);
    }
    async function click(locator) {
      await inEditor(page, locator);
      await locator.click();
    }
    for (const count of [1, 2]) for (const suffix of ['', '-plugin']) {
      f = fixture(count, suffix);
      for (const id of ids) {
        await open(id + suffix);
        assert.equal(await group.getAttribute('data-provider'), id);
        assert.equal(await master.locator('.name').innerText(), sites[id] + ' · 每日自动签到');
        assert.equal(await chosen(master), 'off');
        assert.equal(await manual.innerText(), count === 1 ? '签到' : '签到…');
        assert.equal(await accounts.count(), count);
        for (let i = 0; i < count; i++) {
          assert.equal(await accounts.nth(i).getAttribute('data-key'), key(id, i));
          assert.equal(await chosen(accounts.nth(i)), i ? 'on' : 'off');
        }
        if (id === 'ninek' && suffix) await group.screenshot({ path: path.join(output, `accounts-${count}.png`) });
        passed.push(`${id}${suffix} (${count})`);
      }
    }

    // The card name differs from the ID Magpie needs in its settings APIs.
    const id = 'ninek', agent = id + '-plugin', by = 'plugin:' + id;
    const setMaster = on => write('settings/plugin-checkin', { provider: id, on },
      () => click(master.locator(`[data-seg=${on ? 'on' : 'off'}]`)));
    await write('settings/checkin-account', { key: key(id, 1), on: false }, () => click(accounts.last().locator('[data-seg=off]')));
    assert.equal(await chosen(master), 'off');
    await setMaster(true);
    await write('settings/checkin-at', { by, at: '09:00', zone }, () => click(group.locator('.ci-own-at [data-seg=own]')));
    await write('settings/checkin-at', { by, at: '07:42', zone }, async () => {
      await clock.fill('07:42');
      await clock.press('Enter');
    });
    await setMaster(false);
    assert.equal(await chosen(accounts.last()), 'off');
    await write('usage/checkin-account', { by, key: key(id, 1) }, async () => {
      await click(manual);
      await page.locator('.proto-menu .pm-item').nth(1).click();
    });
    await group.locator('.ci-now-row .sub').filter({ hasText: '已签到 +50' }).waitFor();
    await setMaster(true);
    await open(agent);
    assert.equal(await chosen(master), 'on');
    assert.equal(await chosen(accounts.last()), 'off');
    assert.equal(await clock.inputValue(), '07:42');
    passed.push('independent controls, schedule, manual check-in and reload');

    const { account, ...custom } = f.providers.providers.at(-1);
    f.providers.providers.unshift({ ...custom, id, key: { set: false }, host: 'example.invalid' });
    for (const title of ['NineK · 每日自动签到', '所有服务商的签到时间', '此服务商的签到时间']) {
      await page.goto(origin + '/?view=settings&tab=usage');
      await settingsDrawn(page);
      await page.waitForFunction(() => providers || providersEarly?.got);
      await page.locator('#setQ').fill(title);
      const link = page.locator('#provPrefLinks .agent-pref-link:visible').filter({ hasText: 'NineK' })
        .filter({ has: page.locator('.name', { hasText: title }) });
      await link.locator('button').click();
      await page.waitForURL(url => url.searchParams.get('edit') === agent);
      await page.locator('.editor details.advanced[open]').waitFor();
      await group.locator('.row.pref.flash').waitFor();
      await settingsDrawn(page);
      assert.equal(await group.locator('.row.pref.flash .name').innerText(), title);
      passed.push('settings search: ' + title);
    }

    for (const source of ['editor', 'global']) {
      f = fixture(2, '-plugin');
      await open(agent);
      const user = users[1], spare = page.locator(`.editor .acc[data-account-id="${user}"]`);
      const rename = alias => write('provider/accountname', { id: agent, account: user, alias }, async () => {
        await click(spare.locator('.acct-who .rename'));
        await spare.locator('.rename-in').fill(alias);
        await spare.locator('.rename-in').press('Enter');
      });
      // Release the earliest settings read only after two newer ones have rendered.
      f.hold = { id: f.reads + 1, ...Promise.withResolvers() };
      try {
        await Promise.all([page.waitForRequest(origin + '/api/settings'),
          source === 'editor' ? rename('First') : page.evaluate(() => { void loadSettings(); })]);
        await rename('Second');
        await accounts.locator('.name').filter({ hasText: 'Second' }).waitFor();
        await write('login/off', { agent, user, hours: 0 }, async () => {
          await click(spare.locator('.tick'));
          await page.locator('.proto-menu.off-for .pm-item').first().click();
        });
        await accounts.nth(1).waitFor({ state: 'detached' });
        await page.waitForFunction(() => __settingsReads.asked === __settingsReads.drawn + 1);
        assert.equal(f.reads, f.hold.id + 2);
      } finally { f.hold.resolve(); }
      await settingsDrawn(page);
      assert.equal(await accounts.count(), 1);
      assert.equal(await accounts.getAttribute('data-key'), key(id, 0));
      assert.equal(await manual.innerText(), '签到');
      passed.push(`late ${source} response after rename and disable`);
    }
    assert.deepEqual(errors, []);
    console.log(`${passed.length} checks passed`);
  } catch (error) {
    errors.push(error.message);
    throw error;
  } finally {
    await browser.close();
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ passed, errors }, null, 2));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
