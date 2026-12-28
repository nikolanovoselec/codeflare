// Browser entry for the packaged Chromium smoke. Load the production router,
// Administration shell, API decoders, Analytics components and CSS in this frame.
import { fireEvent, waitFor, within } from '@solidjs/testing-library';

const generatedAt = '2026-12-15T12:00:00.000Z';
const rate = { amount: '1.80', currency: 'CHF', unit: 'hour' };
const longName = 'averylongunbrokenaccountidentityforlayoutverification@department.example.test';
const zeroName = 'zero@example.test';
const missingName = 'roster@example.test';

function report(start, roster) {
  const december = start === '2026-12';
  const bounds = { start, periodStart: `${start}-01`, periodEnd: `${start}-${december ? 31 : 30}` };
  const historyUpdatedAt = `${start}-14T11:54:17.007Z`;
  const dataSince = '2026-09-01T00:00:00.000Z';
  const runtimeSeconds = december ? 44_445_540 : 3600;
  const owner = { email: longName, userKey: 'a'.repeat(64), accountStatus: 'active', deletedAt: null,
    dataSince, historyUpdatedAt, runtimeSeconds, sessionCount: 8, daysUsed: null, sharePercent: 100, cells: [] };
  const users = [owner, { ...owner, email: zeroName, userKey: 'b'.repeat(64), runtimeSeconds: 0, sessionCount: 0, sharePercent: 0 }];
  // The HTTP API includes the directory unless the UI requests recorded owners.
  if (roster !== 'recorded') users.push({ ...owner, email: missingName, userKey: 'c'.repeat(64), dataSince: null,
    historyUpdatedAt: null, runtimeSeconds: null, sessionCount: null, sharePercent: null });
  return {
    ...bounds, period: 'month', source: 'month', timezone: 'UTC', inProgress: december, generatedAt, historyUpdatedAt, dataSince,
    sort: 'runtimeSeconds', direction: 'desc', nextCursor: null, rosterComplete: true, totalUsers: users.length, users,
    summary: { runtimeSeconds, activeUsers: 1, sessionCount: 8, daysUsed: null },
    series: [{ ...bounds, runtimeSeconds, sessionCount: 8, historyUpdatedAt }],
  };
}

// Freeze only this iframe's UTC calendar. No request can fall through to a real API.
const clock = Date.parse(generatedAt);
window.Date = class extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
};
let rosterRefresh;
window.fetch = async (input, init) => {
  const request = new Request(input, init);
  const { origin, pathname, searchParams } = new URL(request.url);
  if (origin === location.origin && request.method === 'GET') {
    if (pathname === '/api/setup/status') return Response.json({ configured: true });
    if (pathname === '/api/admin/configuration') return Response.json({
      mode: 'default', revision: 3, applicableSections: ['usageReports'], activeRunId: null, latest: {},
      sections: { usageReports: { enabled: false, settingsRevision: 3, exportRevision: 'save:december', rate } },
    });
    const start = searchParams.get('start');
    if (pathname === '/api/admin/usage' && searchParams.get('period') === 'month' && searchParams.get('view') === 'report'
        && !searchParams.has('end') && !searchParams.has('cursor') && ['2026-12', '2026-11'].includes(start)) {
      if (searchParams.get('roster') === 'all') await rosterRefresh?.promise;
      return Response.json(report(start, searchParams.get('roster')));
    }
  }
  throw Error(`Unexpected Analytics fixture request: ${request.method} ${request.url}`);
};

const check = (condition, message) => { if (!condition) throw Error(message); };
const visible = node => node?.checkVisibility({ opacityProperty: true, visibilityProperty: true });
const rect = node => node.getBoundingClientRect();
const center = node => node.scrollIntoView({ block: 'center', behavior: 'instant' });
const button = name => within(document.body).getByRole('button', { name });
const page = () => document.querySelector('.admin-analytics-page');
const table = () => page().querySelector('.admin-analytics-users');

function checkFit(root) {
  for (const box of [root, ...root.querySelectorAll('.admin-main, .admin-analytics-page, form, .analytics-segments, .admin-metrics, .admin-metric, .admin-panel, .admin-table-scroll, td')]) {
    check(box.scrollWidth <= box.clientWidth + 1, `${box.className || box.tagName} overflows: ${box.scrollWidth} > ${box.clientWidth}`);
  }
}

function checkTarget(control) {
  // A checkbox's clickable label, not just its glyph, is the touch target.
  const target = control.matches('input[type="checkbox"]') ? control.labels[0] ?? control : control;
  center(target);
  const { x, y, width, height } = rect(target);
  const hit = document.elementFromPoint(x + width / 2, y + height / 2);
  check(visible(target) && target.contains(hit) && (!matchMedia('(pointer: coarse)').matches || (width >= 44 && height >= 44)),
    `Unreachable or undersized ${control.getAttribute('aria-label') || control.innerText || control.value}: ${width}×${height}`);
}

// Check the ends of the painted lines as well as the boxes: overflow:hidden
// and ellipsis can pass scroll-width and checkVisibility checks alone.
function checkText(element, singleLine = false) {
  center(element);
  const range = document.createRange();
  range.selectNodeContents(element);
  const lines = [...range.getClientRects()].filter(line => line.width > 0);
  check(visible(element) && lines.length, `Hidden ${element.innerText}`);
  if (singleLine) check(lines.every(line => Math.abs(line.top - lines[0].top) <= 1), `Split ${element.innerText}`);
  for (const line of lines) {
    for (const x of [line.left + 1, line.right - 1]) {
      check(element.contains(document.elementFromPoint(x, line.y + line.height / 2)), `Clipped or covered ${element.innerText}`);
    }
  }
  return lines.at(-1);
}

function checkRanking() {
  const ranking = table();
  const rows = [...ranking.tBodies[0].rows].filter(visible);
  check(rows.length === 2 && !ranking.innerText.includes(missingName), 'Show only recorded accounts, including recorded zero');
  const headers = [...ranking.tHead.rows[0].cells];
  checkText(within(rows[0]).getByRole('link', { name: longName }));
  checkText(within(rows[1]).getByRole('link', { name: zeroName }));
  const columns = [
    ['Runtime', /12345h 59m/, /\b0s\b/], ['Share', /100%/, /\b0%/],
    ['Sessions', /\b8\b/, /\b0\b/], ['Spend', /22[,'’\s]?222\.77/, /\b0\.00/],
  ];
  for (const [name, ...expected] of columns) {
    const index = headers.findIndex(cell => cell.textContent.includes(name));
    check(index >= 0, `Missing ${name} column`);
    const [first, second] = rows.map((row, i) => {
      const cell = row.cells[index];
      check(expected[i].test(cell.innerText), `Wrong ${name}: ${cell.innerText}`);
      return checkText(cell, name === 'Runtime');
    });
    if (innerWidth >= 768 || name === 'Runtime') {
      check(Math.abs(first.right - second.right) <= 1, `${name} values must align: ${first.right} vs ${second.right}`);
    }
  }
  const metrics = page().querySelector('.admin-metrics');
  check(visible(metrics) && /CHF\s*22[,'’\s]?222\.77/.test(metrics.innerText), 'Usage summary must reflect the saved hourly rate');
  for (const value of metrics.querySelectorAll('strong')) checkText(value);
  const panel = ranking.closest('.admin-panel');
  for (const edge of ['left', 'right']) {
    check(Math.abs(rect(metrics)[edge] - rect(panel)[edge]) <= 1, `Summary and user panel ${edge} edges must align`);
  }
}

async function checkRate() {
  const ui = within(page());
  const amount = ui.getByLabelText('Usage rate', { selector: 'input' });
  const unit = ui.getByLabelText('Rate unit', { selector: 'select' });
  const currency = ui.getByLabelText('Currency');
  check(Number(amount.value) === 1.8 && unit.value === 'hour' && currency.value === 'CHF', 'Expected the saved 1.80 CHF per hour');
  check([...unit.options].map(option => option.value).sort().join() === 'hour,minute,second', 'Expected second, minute and hour units');
  const fields = [amount, unit, currency];
  for (const field of fields) checkTarget(field);
  for (const [index, field] of fields.entries()) {
    const a = rect(field);
    for (const other of fields.slice(index + 1)) {
      const b = rect(other);
      if (a.bottom <= b.top || b.bottom <= a.top) continue;
      check((a.right <= b.left || b.right <= a.left) && Math.abs(a.top + a.bottom - b.top - b.bottom) <= 2,
        'Rate controls sharing a row must align without overlap');
    }
  }
  const name = 'Export spend CSV';
  const action = ui.queryByRole('button', { name }) ?? ui.getByRole('link', { name });
  checkTarget(action);
  check(!action.matches(':disabled, [aria-disabled="true"]'), 'Saved rate must enable spend export');
  if (action instanceof HTMLAnchorElement) {
    const url = new URL(action.href);
    check(url.origin === location.origin && url.pathname === '/api/admin/usage' && url.searchParams.get('format') === 'spend'
      && url.searchParams.get('start') === '2026-12' && url.searchParams.get('revision') === 'save:december', 'Spend download must use the saved revision and applied month');
  }
  for (const [value, expected] of [['minute', 0.03], ['second', 0.0005], ['hour', 1.8]]) {
    fireEvent.change(unit, { target: { value } });
    await waitFor(() => check(unit.value === value && Number(amount.value) === expected, `Hourly rate did not convert to ${value}`));
    check(/CHF\s*22[,'’\s]?222\.77/.test(page().querySelector('.admin-metrics').innerText), `Changing to ${value} repriced the report`);
  }
}

async function checkMonth() {
  const trigger = button('December 2026');
  checkTarget(trigger);
  trigger.click();
  const dialog = await within(document.body).findByRole('dialog');
  checkFit(dialog);
  const stepper = dialog.closest('.analytics-date-stepper');
  const shade = getComputedStyle(stepper, '::before');
  check(shade.backgroundColor === 'rgba(0, 0, 0, 0.5)' && shade.pointerEvents === 'none', 'Month shade must be visual only');
  // Make the pseudo-element hittable just for the paint-order probe over the real navigation.
  const probe = document.head.appendChild(document.createElement('style'));
  probe.textContent = '.analytics-date-stepper::before { pointer-events: auto !important; }';
  try {
    const navigation = document.querySelector(matchMedia('(max-width: 899px)').matches ? '.admin-mobile-header' : '.admin-sidebar');
    const bounds = rect(navigation);
    check(document.elementFromPoint(bounds.left + 8, bounds.top + 8) === stepper, 'Month shade must cover Administration navigation');
    const box = rect(dialog);
    check(dialog.contains(document.elementFromPoint(box.left + 8, box.top + 8)), 'Month picker must stay above its shade');
  } finally { probe.remove(); }
  const months = Array.from({ length: 12 }, (_, index) => {
    const name = new Date(Date.UTC(2026, index, 1)).toLocaleDateString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    return within(dialog).getByRole('button', { name });
  });
  for (const control of dialog.querySelectorAll('button')) checkTarget(control);
  const boxes = months.map(rect);
  const columns = boxes.findIndex(box => box.top > boxes[0].top + 1);
  check(columns > 1 && boxes.every((box, i) => Math.abs(box.left - boxes[i % columns].left) <= 1
    && (i % columns === 0 || box.left >= boxes[i - 1].right)), 'Month chooser must align twelve months in a grid');
  months[10].click();
  await within(document.body).findByRole('table', { name: /usage by user.*30 Nov/i });
  check(!visible(dialog) && new URLSearchParams(location.search).get('start') === '2026-11', 'November selection must apply and close');
  check(table().innerText.includes('1h 00m') && table().innerText.includes('1.80'), 'November must replace the December report at the saved rate');
  checkBounds('Nov', 30);
}

function checkBounds(month, last) {
  const dates = new RegExp(`\\b0?1 ${month}\\w* 2026.*${last} ${month}\\w* 2026.*UTC`, 'i');
  const range = [...page().querySelectorAll('h2, p, .admin-analytics-range')].find(node =>
    visible(node) && dates.test(node.innerText.replace(/\s+/g, ' ')));
  check(range, `Expected both full ${month} UTC dates`);
  checkText(range);
}

window.analytics = {
  async prepare(width, scale, touch, zoom) {
    check(innerWidth === width && matchMedia('(pointer: coarse)').matches === touch, 'Unexpected viewport or pointer');
    document.documentElement.style.fontSize = `${scale}%`;
    document.documentElement.style.zoom = `${zoom}%`;
    await import('../../web-ui/src/index.tsx');
    await within(document.body).findByRole('table', { name: /usage by user/i }, { timeout: 3000 });
    await document.fonts.ready;
    const rootStyle = getComputedStyle(document.documentElement);
    check(parseFloat(rootStyle.zoom) === zoom / 100 && parseFloat(rootStyle.fontSize) === 16 * scale / 100, 'Unexpected zoom or text size');
    button('Day').focus();
  },
  async verify() {
    const week = button('Week');
    const focus = getComputedStyle(week), idle = getComputedStyle(button('Day'));
    const outline = parseFloat(focus.outlineWidth) > 0 && focus.outline !== idle.outline && focus.outlineColor !== 'rgba(0, 0, 0, 0)';
    const glow = focus.boxShadow !== 'none' && focus.boxShadow !== idle.boxShadow && !focus.boxShadow.startsWith('rgba(0, 0, 0, 0)');
    check(document.activeElement === week && week.matches(':focus-visible') && (outline || glow), 'Tab must visibly focus Week');
    checkFit(document.querySelector('.admin-shell'));
    for (const control of page().querySelectorAll('button, input, select, a, summary')) {
      if (visible(control)) checkTarget(control);
    }
    checkBounds('Dec', 31);
    checkRanking();
    await checkRate();
    await checkMonth();
    const amount = within(page()).getByLabelText('Usage rate', { selector: 'input' });
    fireEvent.input(amount, { target: { value: '2.40' } });
    await waitFor(() => check(/CHF\s*2\.40/.test(page().querySelector('.admin-metrics').innerText), 'The one-hour report must preview the edited rate'));
    const all = within(page()).getByRole('checkbox', { name: /show all accounts/i });
    check(!all.checked && !table().innerText.includes(missingName), 'Month navigation must keep the recorded roster');
    const shell = document.querySelector('.admin-shell');
    const phone = innerWidth === 375;
    if (phone) {
      center(all);
      rosterRefresh = Promise.withResolvers();
    }
    const offset = shell.scrollTop;
    all.click();
    if (phone) {
      const loading = await within(page()).findByText(/loading organization usage/i);
      await new Promise(requestAnimationFrame);
      check(offset > 0 && rect(loading).bottom < shell.clientHeight,
        'Roster check must scroll past the range supported by the loading message alone');
      check(shell.scrollTop === offset, 'A pending roster request must not clamp scroll');
      rosterRefresh.resolve();
    }
    const missing = await within(page()).findByText(missingName);
    check(table().contains(missing) && missing.closest('tr').innerText.includes('No record'), 'Missing usage must be distinct from zero');
    if (phone) {
      await new Promise(requestAnimationFrame);
      check(new URLSearchParams(location.search).get('roster') === 'all' && shell.scrollTop === offset,
        `Roster query must preserve Analytics scroll: ${offset} became ${shell.scrollTop}`);
    }
    button('Custom').click();
    for (const label of ['From', 'To']) checkTarget(await within(page()).findByLabelText(label));
    checkTarget(button('Apply'));
    checkFit(document.querySelector('.admin-shell'));
    // The schedule must use the saved price, not the unsaved preview. No delivery is queued.
    shell.scrollTop = shell.scrollHeight;
    within(page()).getByRole('link', { name: 'Monthly email reports' }).click();
    const ui = within(document.body);
    const enable = await ui.findByRole('checkbox', { name: 'Enable monthly reports' });
    check(!enable.checked && document.body.innerText.includes('CHF 1.80 per hour'), 'Monthly CSV must be opt-in at the saved rate');
    enable.click();
    const recipients = await ui.findByLabelText('Recipients, one email per line');
    fireEvent.input(recipients, { target: { value: 'reports@example.test' } });
    const values = new FormData(enable.form);
    check(values.has('enabled') && values.get('recipients') === 'reports@example.test' && values.get('timezone') === 'UTC'
      && JSON.parse(values.get('rate')).amount === '1.80', 'Email settings must retain the saved price and selected recipient');
    const menu = ui.queryByRole('button', { name: 'Open administration navigation' });
    if (menu) {
      menu.focus();
      menu.click();
      const drawer = await ui.findByRole('dialog', { name: 'Administration' });
      check(drawer.contains(document.activeElement), 'Opening navigation must focus its controls');
      within(drawer).getByRole('button', { name: 'Close navigation' }).click();
      await waitFor(() => check(document.activeElement === menu, 'Dismissal must return focus to the menu'));
    }
    shell.scrollTop = shell.scrollHeight;
    if (menu) menu.click();
    const navigation = menu ? await ui.findByRole('dialog', { name: 'Administration' }) : document.body;
    if (menu) check(navigation.open && navigation.contains(document.activeElement) && menu.getAttribute('aria-expanded') === 'true',
      'Reopening navigation after dismissal must focus the open drawer');
    within(navigation).getByRole('link', { name: 'Environment' }).click();
    const heading = await ui.findByRole('heading', { name: 'Environment', level: 1 });
    await new Promise(requestAnimationFrame);
    const title = rect(heading);
    check(title.top >= (menu ? rect(menu).bottom : 0) && heading.contains(document.elementFromPoint(title.left + 2, title.top + 2)),
      'Route changes must show the destination title below navigation, even after scrolling');
    checkFit(shell);

    if (innerWidth === 899) {
      check(!navigation.open && menu.getAttribute('aria-expanded') === 'false', 'Route selection must dismiss navigation before reopening');
      menu.click();
      const drawer = await ui.findByRole('dialog', { name: 'Administration' });
      frameElement.style.width = '899.5px';
      await new Promise(requestAnimationFrame);
      // Some engines round a fractional iframe down to a whole CSS pixel.
      if (matchMedia('(max-width: 899px)').matches) frameElement.style.width = '900px';
      await waitFor(() => check(!drawer.open && !visible(menu), 'Leaving mobile mode must release the modal drawer'));
      const analytics = within(ui.getByRole('navigation', { name: 'Administration' })).getByRole('link', { name: 'Analytics' });
      analytics.focus();
      check(document.activeElement === analytics, 'Desktop navigation must accept focus after resizing');
    }
  },
};
