'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { parseHTML, DOMParser } = require('linkedom');

const cache = require('../src/common/cache.js');
const parseList = require('../src/common/parse-list.js');
const parseDetail = require('../src/common/parse-detail.js');
const schema = require('../src/common/schema.js');
const write = require('../src/common/write.js');
const members = require('../src/common/members.js');
const branches = require('../src/common/branches.js');
const edit = require('../src/detail/edit.js');
const table = require('../src/list/table.js');
const corpus = require('../src/done/corpus.js');
const view = require('../src/done/view.js');
const statistics = require('../src/stats/statistics.js');

const allowlist = require('../src/common/allowlist.js');

const { fakeStorage } = require('../test-support/storage.js');

test.before(async () => {
  allowlist.setStorage({
    get: async () => ({ [allowlist.STORAGE_KEY]: ['git-utensils/spoon-knife'] }),
    set: async () => {},
  });
  await allowlist.load();
});

globalThis.DOMParser = /** @type {typeof globalThis.DOMParser} */ (
  /** @type {unknown} */ (DOMParser)
);

const REF = { owner: 'git-utensils', repo: 'Spoon-Knife' };

const TRIAGE_ID = 'GHSA-jmvx-2wfw-xfgj';

test('the storage stand-in holds a copy of what it was seeded with', async () => {
  const held = { advisory: { read: 1 } };
  const store = fakeStorage(held);
  await store.set({ advisory: { read: 2 } });
  assert.deepStrictEqual(held, { advisory: { read: 1 } }, 'a write reached the seed');
  assert.deepStrictEqual((await store.get('advisory'))['advisory'], { read: 2 });
});

const MINUTE = 60 * 1000;

let clockAt = Date.parse('2026-08-27T12:00:00Z');
cache.setClock(() => clockAt);
cache.setStorage(fakeStorage());

/** @type {Record<string, string>} */
const pages = {};

/** @type {string[]} */
const asked = [];

/**
 * Run each path's callback once, when its request is received.
 *
 * @type {Record<string, () => Promise<void>>}
 */
const during = {};

/**
 * @type {import('../src/list/table.js').RefreshOptions}
 */
const QUEUE_OPTIONS = {
  storage: cache.storageOf(),
  now: () => clockAt,
  wait: async (ms) => {
    clockAt += ms;
  },
  fetch: async (url) => {
    asked.push(url);
    const act = during[url];
    if (act !== undefined) {
      delete during[url];
      await act();
    }
    const body = pages[url];
    if (body === undefined) return { status: 404, text: async () => '' };
    return { status: 200, text: async () => body };
  },
};

table.queueFor(REF, QUEUE_OPTIONS);

/**
 * @param {string} name
 * @returns {string} one fixture's markup.
 */
function fixture(name) {
  return fs.readFileSync(path.join(__dirname, '..', 'testdata', name), 'utf8');
}

/**
 * @param {string} html
 * @returns {Document}
 */
function document(html) {
  return /** @type {Document} */ (/** @type {unknown} */ (parseHTML(html).document));
}

/**
 * @param {string} name
 * @returns {Document}
 */
function listPage(name) {
  return document(
    '<!doctype html><html><head></head><body><div id="repo-content-turbo-frame">' +
      fixture(name) +
      '</div></body></html>'
  );
}

/**
 * Staging a closure reason includes asynchronous fingerprint calculations.
 *
 * @returns {Promise<void>}
 */
async function settled() {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

/**
 * @param {ParentNode} scope
 * @param {string} selector
 * @returns {Element}
 */
function one(scope, selector) {
  const found = scope.querySelector(selector);
  if (found === null) throw new Error(`nothing matched ${selector}`);
  return found;
}

/**
 * @param {ParentNode} scope
 * @param {string} selector
 * @returns {string}
 */
function textOf(scope, selector) {
  return (one(scope, selector).textContent ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * @param {ParentNode} scope
 * @param {string} selector
 * @returns {string[]} The matched texts with whitespace collapsed.
 */
function textsOf(scope, selector) {
  return Array.from(scope.querySelectorAll(selector)).map((node) =>
    (node.textContent ?? '').replace(/\s+/g, ' ').trim()
  );
}

/**
 * linkedom reads a select's value from the selected attribute.
 *
 * @param {Element} select
 * @param {string} value
 * @returns {void}
 */
function choose(select, value) {
  for (const option of select.querySelectorAll('option')) {
    if ((option.getAttribute('value') ?? '') === value) option.setAttribute('selected', '');
    else option.removeAttribute('selected');
  }
  const view = select.ownerDocument?.defaultView;
  if (view === null || view === undefined) throw new Error('the document has no view');
  select.dispatchEvent(new view.Event('change', { bubbles: true }));
}

/**
 * @param {Element} row
 * @returns {string} The chip texts under the title, separated by spaces.
 */
function chipLine(row) {
  return textsOf(row, '.bghsa-done-chips span.Label').join(' ');
}

/**
 * @param {Element} row
 * @returns {string} The state chip text, or an empty string.
 */
function stateLine(row) {
  return textsOf(row, '.bghsa-done-state span.Label').join(' ');
}

/**
 * @param {Element} node
 * @param {string} selector
 * @returns {string[]} how each chip that selector finds is colored: every class
 *   on it other than `Label`, in the order it carries them.
 */
function colorsOf(node, selector) {
  return Array.from(node.querySelectorAll(selector)).map((label) =>
    (label.getAttribute('class') ?? '')
      .split(/\s+/)
      .filter((name) => name !== '' && name !== 'Label')
      .join(' ')
  );
}

/**
 * @param {Element} row
 * @returns {string[]} how each chip under one row's title is colored.
 */
function chipColors(row) {
  return colorsOf(row, '.bghsa-done-chips span.Label');
}

/**
 * @param {Element} row
 * @returns {string[]} how the state chip in its own cell is colored.
 */
function stateColors(row) {
  return colorsOf(row, '.bghsa-done-state span.Label');
}

/**
 * @param {Element} row
 * @param {string} prefix The surface class prefix.
 * @returns {string[]} The columns after the title, in display order.
 */
function cellsOf(row, prefix) {
  return Array.from(row.children)
    .slice(1)
    .map((cell) => {
      if (cell.querySelector(`.bghsa-${prefix}-closure`) !== null) return 'reason';
      if (cell.querySelector(`.bghsa-${prefix}-owners`) !== null) return 'owners';
      if (cell.classList.contains(`bghsa-${prefix}-state`)) return 'state';
      if (cell.classList.contains(`bghsa-${prefix}-observed`)) return 'observed';
      return cell.getAttribute('class') ?? '';
    });
}

/**
 * @param {Document} doc
 * @param {string} ghsaId
 * @returns {Element} The advisory row in the completed list.
 */
function doneRow(doc, ghsaId) {
  return one(doc, `#${view.ROOT_ID} [data-bghsa-ghsa="${ghsaId}"]`);
}

/**
 * @param {Document} doc
 * @returns {HTMLElement} the toggle this view puts on the bar.
 */
function doneToggle(doc) {
  return /** @type {HTMLElement} */ (
    /** @type {unknown} */ (one(doc, `#${table.ROOT_ID} .bghsa-done-toggle`))
  );
}

/**
 * @param {Document} doc
 * @returns {HTMLElement} the toggle that opens the statistics.
 */
function statsToggle(doc) {
  return /** @type {HTMLElement} */ (
    /** @type {unknown} */ (one(doc, `#${table.ROOT_ID} .bghsa-stats-toggle`))
  );
}

/**
 * @param {Document} doc
 * @returns {HTMLElement} the toggle that restores GitHub's view.
 */
function githubToggle(doc) {
  return /** @type {HTMLElement} */ (
    /** @type {unknown} */ (one(doc, `#${table.ROOT_ID} .bghsa-list-toggle`))
  );
}

/**
 * @param {string} suffix
 * @returns {string}
 */
function ghsa(suffix) {
  return `GHSA-${suffix}-${suffix}-${suffix}`;
}

/**
 * @param {{ state: string, ids: readonly string[], counts?: Record<string, number> }} page
 * @returns {string}
 */
function listHtml(page) {
  const label = /** @type {string} */ (parseList.STATES[page.state]);
  const base = `/${REF.owner}/${REF.repo}/security/advisories`;
  const counts = page.counts ?? {};
  const tabs = Object.entries(parseList.STATES)
    .map(
      ([state, name]) =>
        `<li class="SegmentedControl-item"><a href="${base}?state=${state}"${
          state === page.state ? ' aria-current="true"' : ''
        }>${counts[state] ?? 0} ${name}</a></li>`
    )
    .join('');
  const rows = page.ids
    .map(
      (id) =>
        '<div class="Box-row Box-row--drag-hide">' +
        `<a class="Link--primary" href="${base}/${id}">Title ${id}</a>` +
        `<span class="tooltipped" aria-label="${label} advisory"></span>` +
        '<span class="Label" title="Severity: High">High</span>' +
        '<span class="opened-by">opened <relative-time datetime="2026-03-02T00:00:00Z">' +
        '</relative-time> by <a class="author" href="/prakleumas">prakleumas</a></span>' +
        '</div>'
    )
    .join('');
  // GitHub places pagination beside the Box.
  return (
    `<div id="advisories"><segmented-control><ul>${tabs}</ul></segmented-control>` +
    `<div class="Box">${rows}</div>` +
    '<div class="paginate-container"><div class="pagination">' +
    '<span class="previous_page disabled">Previous</span>' +
    '<span class="next_page disabled">Next</span>' +
    '</div></div></div>'
  );
}

/**
 * @param {{ ghsaId: string, state: string, reportedAt: string }} advisory
 * @returns {string}
 */
function detailHtml(advisory) {
  return (
    `<div class="gh-header-meta"><span class="State">${advisory.state}</span>` +
    '<span class="Label--large" title="Severity: High">High</span>' +
    `<span class="user-select-contain">${advisory.ghsaId}</span></div>` +
    '<div class="js-repository-advisory-details"><div class="Box-header timeline-comment-header">' +
    '<a class="author" href="/prakleumas">prakleumas</a> opened ' +
    `<relative-time datetime="${advisory.reportedAt}"></relative-time></div></div>`
  );
}

/**
 * @param {string} ghsaId
 * @returns {string}
 */
function detailUrl(ghsaId) {
  return `/${REF.owner}/${REF.repo}/security/advisories/${ghsaId}`;
}

/**
 * @param {Partial<import('../src/common/parse-detail.js').ParsedDetail>} fields
 * @returns {import('../src/common/parse-detail.js').ParsedDetail}
 */
function advisory(fields) {
  return {
    ref: null,
    viewer: null,
    ghsaId: null,
    state: null,
    severity: null,
    severityLabel: null,
    severityClass: null,
    reportedAt: null,
    reporter: null,
    title: null,
    description: null,
    severityField: null,
    severityFieldPresent: false,
    cvssV3: null,
    cvssV3Present: false,
    cvssV4: null,
    cvssV4Present: false,
    cveId: null,
    cveSelection: null,
    descriptionOriginal: null,
    descriptionRevision: null,
    comments: [],
    timeline: [],
    fork: null,
    collaborators: [],
    packages: null,
    ...fields,
  };
}

/**
 * Timeline text starts with the actor login, followed by the event phrase.
 *
 * @param {{ at: string, text: string }} fields
 * @returns {import('../src/common/parse-detail.js').TimelineEvent}
 */
function event(fields) {
  return {
    id: `event-${fields.at}`,
    actor: 'samuelkarp',
    at: fields.at,
    text: `samuelkarp ${fields.text}`,
  };
}

/**
 * @param {{
 *   ghsaId: string,
 *   state: string,
 *   title?: string | null,
 *   severity?: string | null,
 *   severityClass?: string | null,
 *   openedAt?: string | null,
 *   advisory?: import('../src/common/parse-detail.js').ParsedDetail | null,
 * }} fields
 * @returns {import('../src/done/corpus.js').CorpusMember}
 */
function member(fields) {
  const read = fields.advisory ?? null;
  return {
    ghsaId: fields.ghsaId,
    state: fields.state,
    seenAt: 0,
    advisory: read,
    observedAt: read === null ? null : Date.parse('2026-08-27T09:00:00Z'),
    row: {
      ghsaId: fields.ghsaId,
      owner: REF.owner,
      repo: REF.repo,
      href: `/${REF.owner}/${REF.repo}/security/advisories/${fields.ghsaId}`,
      title: fields.title ?? null,
      state: fields.state,
      severity: fields.severity ?? null,
      severityLabel: null,
      severityClass: fields.severityClass ?? null,
      openedAt: fields.openedAt ?? null,
      reporter: 'prakleumas',
    },
  };
}

/**
 * @param {readonly import('../src/done/corpus.js').CorpusMember[]} members
 * @param {{ complete?: boolean, running?: boolean, expected?: Record<string, number | null> }} [over]
 * @returns {import('../src/done/corpus.js').Corpus}
 */
function corpusOf(members, over = {}) {
  return {
    members: [...members],
    unread: members.filter((each) => each.advisory === null).map((each) => each.ghsaId),
    complete: over.complete ?? true,
    running: over.running ?? false,
    expected: over.expected ?? { published: null, closed: null },
  };
}

/**
 * Build the corpus from crawled rows and cached records through membersOf.
 *
 * @param {readonly { ghsaId: string, state: string, record?: unknown }[]} entries
 * @returns {Promise<import('../src/done/corpus.js').Corpus>}
 */
async function cachedCorpus(entries) {
  /** @type {Record<string, unknown>} */
  const stored = {};
  /** @type {import('../src/common/crawl.js').CrawledList} */
  const list = { walks: {}, rows: {} };
  for (const entry of entries) {
    list.rows[entry.ghsaId] = {
      row: member({ ghsaId: entry.ghsaId, state: entry.state }).row,
      state: entry.state,
      seenAt: clockAt,
    };
    if (entry.record === undefined) continue;
    const key = /** @type {string} */ (cache.advisoryKey({ ...REF, ghsaId: entry.ghsaId }));
    stored[key] = { record: entry.record, observedAt: clockAt, state: entry.state };
  }
  return corpus.membersOf(REF, list, {
    storage: fakeStorage(stored),
    at: clockAt,
    complete: true,
    expected: { published: null, closed: null },
  });
}

/**
 * @param {import('../src/done/corpus.js').Corpus | null} [corpus]
 * @returns {Promise<Document>}
 */
async function page(corpus = null) {
  const doc = listPage('list-page-triage.html');
  const root = await table.render(doc);
  if (root === null) throw new Error('the page offered no anchor');
  if (corpus !== null) {
    view.setState(doc, { corpus, ref: REF });
    view.draw(doc);
  }
  return doc;
}

test('the done view is reached from a toggle beside the one for GitHub', async () => {
  const published = [ghsa('aaaa'), ghsa('bbbb')];
  const closed = [ghsa('cccc')];
  const base = `/${REF.owner}/${REF.repo}/security/advisories`;
  pages[`${base}?state=published`] = listHtml({
    state: 'published',
    ids: published,
    counts: { published: 2, closed: 1 },
  });
  pages[`${base}?state=closed`] = listHtml({
    state: 'closed',
    ids: closed,
    counts: { published: 2, closed: 1 },
  });
  for (const id of published) {
    pages[detailUrl(id)] = detailHtml({
      ghsaId: id,
      state: 'Published',
      reportedAt: '2026-03-02T00:00:00Z',
    });
  }
  for (const id of closed) {
    pages[detailUrl(id)] = detailHtml({
      ghsaId: id,
      state: 'Closed',
      reportedAt: '2026-04-05T00:00:00Z',
    });
  }

  const doc = await page();
  const toggle = doneToggle(doc);
  assert.strictEqual(
    (toggle.textContent ?? '').trim(),
    'Show completed',
    'the toggle offers the view'
  );
  assert.ok(
    toggle.previousElementSibling === githubToggle(doc),
    "the toggle sits beside the one that restores GitHub's view"
  );

  const before = asked.length;
  toggle.click();
  await view.collect(doc);

  assert.strictEqual(table.viewMode(doc), view.MODE, 'the page is on the done view');
  assert.strictEqual(
    (doneToggle(doc).textContent ?? '').trim(),
    'Show open',
    'and the toggle offers the way back'
  );

  // A page load that starts on this view walks and reads the completed
  // advisories first, then walks the open lists. No open table asked for the
  // open advisories. None of them is read.
  const parsed = table.pageOf(doc);
  assert.ok(parsed !== null, 'the page reads as a list');
  await table.walk(doc, parsed);
  assert.deepStrictEqual(asked.slice(before), [
    `${base}?state=published`,
    `${base}?state=closed`,
    detailUrl(published[0] ?? ''),
    detailUrl(published[1] ?? ''),
    detailUrl(closed[0] ?? ''),
    `${base}?state=triage`,
    `${base}?state=draft`,
  ]);

  const rows = doc.querySelectorAll(`#${view.ROOT_ID} li.bghsa-done-row`);
  assert.strictEqual(rows.length, 3, `rows on the done view: ${rows.length}`);
  assert.deepStrictEqual(
    Array.from(rows).map((row) => row.getAttribute('data-bghsa-ghsa')),
    [...published, ...closed].sort()
  );
  assert.deepStrictEqual(
    Array.from(rows).map(stateLine),
    ['Published', 'Published', 'Closed'],
    'each row says which done state it is in'
  );
  assert.deepStrictEqual(
    Array.from(rows).map(chipLine),
    ['High', 'High', ''],
    'and carries its severity under the title'
  );
  assert.strictEqual(
    textOf(doc, `#${view.ROOT_ID} .bghsa-done-count`),
    '3 advisories',
    'the header counts what the view holds'
  );

  const inserted = one(doc, `#${view.ROOT_ID}`).querySelectorAll(
    table.PARSED_SELECTORS.join(', ')
  ).length;
  assert.strictEqual(inserted, 0, `nodes parse-list would key on: ${inserted}`);
  const reread = parseList.parseList(doc);
  assert.strictEqual(reread?.rows.length, 1, "a re-read still finds GitHub's one row");
});

test("the four views converge, and GitHub's own view comes back whole", async () => {
  const doc = await page(
    corpusOf([member({ ghsaId: ghsa('dddd'), state: 'published', title: 'A published advisory' })])
  );
  const container = one(doc, '#advisories');
  const native = table.nativeControls(container);
  const listBox = one(doc, `#${table.ROOT_ID} .bghsa-list-box`);

  /**
   * @returns {string} The visible views, joined by "+".
   */
  const showing = () => {
    const shown = [];
    if (native.some((node) => !node.classList.contains(table.HIDDEN_CLASS))) shown.push('native');
    if (!listBox.classList.contains(table.HIDDEN_CLASS)) shown.push('table');
    if (!one(doc, `#${view.ROOT_ID}`).classList.contains(table.HIDDEN_CLASS)) shown.push('done');
    if (!one(doc, `#${statistics.ROOT_ID}`).classList.contains(table.HIDDEN_CLASS)) {
      shown.push('statistics');
    }
    return shown.join('+');
  };

  /**
   * @param {HTMLElement} node
   * @returns {void} Clicks a visible control; fails if the control is hidden.
   */
  const press = (node) => {
    assert.ok(
      !node.classList.contains(table.HIDDEN_CLASS),
      `pressed a control held out of view: ${node.className}`
    );
    node.click();
  };

  assert.strictEqual(showing(), 'table', 'a fresh page comes up on the table');

  press(doneToggle(doc));
  assert.strictEqual(showing(), 'done');
  press(statsToggle(doc));
  assert.strictEqual(showing(), 'statistics', 'the statistics open from the done view');
  press(doneToggle(doc));
  assert.strictEqual(showing(), 'done', 'and the done view from the statistics');
  press(githubToggle(doc));
  assert.strictEqual(showing(), 'native', "the done view gives way to GitHub's");

  assert.ok(
    doneToggle(doc).classList.contains(table.HIDDEN_CLASS),
    "the done toggle is out of reach while GitHub's view is showing"
  );
  assert.ok(
    statsToggle(doc).classList.contains(table.HIDDEN_CLASS),
    "the statistics toggle is out of reach while GitHub's view is showing"
  );

  press(githubToggle(doc));
  assert.strictEqual(showing(), 'table', 'the way back lands on the table');
  press(statsToggle(doc));
  assert.strictEqual(showing(), 'statistics', 'the statistics open from the table');
  press(githubToggle(doc));
  assert.strictEqual(showing(), 'native', "the statistics give way to GitHub's");
  press(githubToggle(doc));
  assert.strictEqual(showing(), 'table', 'and the way back lands on the table again');
  press(statsToggle(doc));
  assert.strictEqual(showing(), 'statistics');
  press(statsToggle(doc));
  assert.strictEqual(showing(), 'table', 'pressing it again gives the table back');
  press(doneToggle(doc));
  assert.strictEqual(showing(), 'done');
  press(doneToggle(doc));
  assert.strictEqual(showing(), 'table', 'and so does pressing the done toggle again');

  for (const open of [() => {}, () => press(doneToggle(doc)), () => press(statsToggle(doc))]) {
    open();
    press(githubToggle(doc));
    assert.strictEqual(showing(), 'native');
    assert.strictEqual(
      doc.querySelectorAll('#advisories div.Box-row--drag-hide').length,
      1,
      "GitHub's own rows"
    );
    assert.strictEqual(
      doc.querySelectorAll('#advisories segmented-control a[href]').length,
      4,
      'the state tabs'
    );
    assert.strictEqual(
      doc.querySelectorAll('#advisories repository-advisories-filter form').length,
      1,
      'the query form'
    );
    press(githubToggle(doc));
    assert.strictEqual(showing(), 'table');
  }

  assert.ok(
    doc.getElementById(view.ROOT_ID) !== null,
    'the done view is held out of view, not taken away'
  );
  assert.ok(
    doc.getElementById(statistics.ROOT_ID) !== null,
    'and so are the statistics'
  );
});

test('the state chip is colored by the ending and the severity by GitHub', async () => {
  const painted = ghsa('aaaa');
  const read = ghsa('bbbb');
  const bare = ghsa('cccc');
  const neither = ghsa('cccd');
  const doc = await page(
    await corpusOf([
      // Use a class inconsistent with the severity to check that the supplied class is preserved.
      member({
        ghsaId: painted,
        state: 'published',
        severity: 'low',
        severityClass: 'Label--orange',
      }),
      member({
        ghsaId: read,
        state: 'published',
        severity: 'low',
        severityClass: 'Label--orange',
        advisory: advisory({
          ref: { ...REF, ghsaId: read },
          ghsaId: read,
          state: 'Published',
          severity: 'moderate',
          severityLabel: 'Moderate',
          severityClass: 'Label--warning',
        }),
      }),
      member({ ghsaId: bare, state: 'published', severity: 'low' }),
      // The advisory was crawled as closed and read as triage.
      // The row follows the advisory read.
      member({
        ghsaId: neither,
        state: 'closed',
        severity: 'low',
        advisory: advisory({
          ref: { ...REF, ghsaId: neither },
          ghsaId: neither,
          state: 'Triage',
          severity: 'low',
          severityLabel: 'Low',
        }),
      }),
    ])
  );

  assert.deepStrictEqual(stateLine(doneRow(doc, painted)), 'Published');
  assert.deepStrictEqual(chipLine(doneRow(doc, painted)), 'Low');
  assert.deepStrictEqual(
    stateColors(doneRow(doc, painted)),
    ['Label--secondary bghsa-tone-success'],
    'a published advisory reads green'
  );
  assert.deepStrictEqual(
    chipColors(doneRow(doc, painted)),
    ['Label--orange bghsa-fill'],
    'beside a severity filled in its own color'
  );

  assert.deepStrictEqual(stateLine(doneRow(doc, read)), 'Published');
  assert.deepStrictEqual(chipLine(doneRow(doc, read)), 'Moderate');
  assert.deepStrictEqual(
    chipColors(doneRow(doc, read)),
    ['Label--warning bghsa-fill'],
    'the severity color comes from whichever read supplied the level'
  );

  assert.deepStrictEqual(
    chipColors(doneRow(doc, bare)),
    ['Label--secondary bghsa-fill'],
    'a severity GitHub carried no modifier on'
  );

  assert.deepStrictEqual(stateLine(doneRow(doc, neither)), 'Triage');
  assert.deepStrictEqual(chipLine(doneRow(doc, neither)), 'Low');
  assert.deepStrictEqual(
    stateColors(doneRow(doc, neither)),
    ['Label--secondary'],
    'a state that is neither ending takes no color'
  );
  assert.deepStrictEqual(
    chipColors(doneRow(doc, neither)),
    ['Label--secondary'],
    'and its severity takes no fill'
  );

  for (const name of ['bghsa-tone-done', 'bghsa-tone-success', 'bghsa-fill']) {
    assert.ok(view.STYLE_TEXT.includes(`.${name} {`), `no rule defines .${name}`);
  }
});

test("a completed row carries the line GitHub's own row carried", async () => {
  const closed = ghsa('ceec');
  const doc = await page(
    await corpusOf([member({ ghsaId: closed, state: 'closed', openedAt: '2026-03-14T00:00:00Z' })])
  );

  assert.strictEqual(
    textOf(doneRow(doc, closed), '.bghsa-done-meta'),
    `${closed} opened 2026-03-14 by prakleumas`
  );
});

test('a completed row names the day the advisory ended after that line', async () => {
  const closed = ghsa('cfca');
  const published = ghsa('cfcb');
  const neither = ghsa('cfcc');
  const doc = await page(
    await corpusOf([
      member({
        ghsaId: closed,
        state: 'closed',
        openedAt: '2026-03-14T00:00:00Z',
        advisory: advisory({
          ghsaId: closed,
          state: 'Closed',
          timeline: [event({ at: '2026-08-02T09:00:00Z', text: 'closed this as not planned' })],
        }),
      }),
      member({
        ghsaId: published,
        state: 'published',
        openedAt: '2026-03-14T00:00:00Z',
        advisory: advisory({
          ghsaId: published,
          state: 'Published',
          timeline: [event({ at: '2026-08-02T09:00:00Z', text: 'published this advisory' })],
        }),
      }),
      member({
        ghsaId: neither,
        state: 'closed',
        openedAt: '2026-03-14T00:00:00Z',
        advisory: advisory({ ghsaId: neither, state: 'Closed' }),
      }),
    ])
  );

  assert.strictEqual(
    textOf(doneRow(doc, closed), '.bghsa-done-meta'),
    `${closed} opened 2026-03-14 by prakleumas closed 2026-08-02`,
    'a closed row'
  );
  assert.strictEqual(
    textOf(doneRow(doc, published), '.bghsa-done-meta'),
    `${published} opened 2026-03-14 by prakleumas published 2026-08-02`,
    'a published row'
  );
  assert.strictEqual(
    textOf(doneRow(doc, neither), '.bghsa-done-meta'),
    `${neither} opened 2026-03-14 by prakleumas`,
    'a row whose ending nothing named'
  );
});

test('the ending a completed row takes is the one its state names', async () => {
  // The current state selects the ending used for display and sorting.
  // For triage advisories, prior close events are excluded from the current ending.
  const closed = ghsa('eaaa');
  const reopened = ghsa('ebbb');
  const revived = ghsa('eccc');
  const doc = await page(
    await corpusOf([
      member({
        ghsaId: closed,
        state: 'closed',
        openedAt: '2026-03-14T00:00:00Z',
        advisory: advisory({
          ghsaId: closed,
          state: 'Closed',
          timeline: [event({ at: '2026-06-15T09:00:00Z', text: 'closed this as not planned' })],
        }),
      }),
      member({
        ghsaId: reopened,
        state: 'published',
        openedAt: '2026-03-14T00:00:00Z',
        advisory: advisory({
          ghsaId: reopened,
          state: 'Published',
          timeline: [
            event({ at: '2026-05-01T09:00:00Z', text: 'closed this as not planned' }),
            event({ at: '2026-08-02T09:00:00Z', text: 'published this advisory' }),
          ],
        }),
      }),
      member({
        ghsaId: revived,
        state: 'closed',
        openedAt: '2026-03-14T00:00:00Z',
        advisory: advisory({
          ghsaId: revived,
          state: 'Triage',
          timeline: [event({ at: '2026-07-01T09:00:00Z', text: 'closed this as not planned' })],
        }),
      }),
    ])
  );

  assert.strictEqual(
    textOf(doneRow(doc, reopened), '.bghsa-done-meta'),
    `${reopened} opened 2026-03-14 by prakleumas published 2026-08-02`,
    'the publication it ended at, and not the close it came back from'
  );
  assert.strictEqual(
    textOf(doneRow(doc, revived), '.bghsa-done-meta'),
    `${revived} opened 2026-03-14 by prakleumas`,
    'no ending on the row whose state names neither'
  );
  assert.strictEqual(
    shownIds(doc),
    [reopened, closed, revived].join(' '),
    'sorted by that publication, and the row with no ending below both'
  );
});

test('a completed row takes the last of the endings its state names', async () => {
  // Rows use the latest close or publication. Timing metrics use the first.
  // These events produce different row orders for the two choices.
  const reopened = ghsa('gaaa');
  const republished = ghsa('gbbb');
  const once = ghsa('gccc');
  const doc = await page(
    await corpusOf([
      member({
        ghsaId: reopened,
        state: 'closed',
        openedAt: '2026-03-14T00:00:00Z',
        advisory: advisory({
          ghsaId: reopened,
          state: 'Closed',
          timeline: [
            event({ at: '2026-05-01T09:00:00Z', text: 'closed this as not planned' }),
            event({ at: '2026-08-02T09:00:00Z', text: 'closed this as not planned' }),
          ],
        }),
      }),
      member({
        ghsaId: republished,
        state: 'published',
        openedAt: '2026-03-14T00:00:00Z',
        advisory: advisory({
          ghsaId: republished,
          state: 'Published',
          timeline: [
            event({ at: '2026-04-10T09:00:00Z', text: 'published this advisory' }),
            event({ at: '2026-07-20T09:00:00Z', text: 'published this advisory' }),
          ],
        }),
      }),
      member({
        ghsaId: once,
        state: 'closed',
        openedAt: '2026-03-14T00:00:00Z',
        advisory: advisory({
          ghsaId: once,
          state: 'Closed',
          timeline: [event({ at: '2026-06-15T09:00:00Z', text: 'closed this as not planned' })],
        }),
      }),
    ])
  );

  assert.strictEqual(
    textOf(doneRow(doc, reopened), '.bghsa-done-meta'),
    `${reopened} opened 2026-03-14 by prakleumas closed 2026-08-02`,
    'the close it is sitting in, and not the close it came back from'
  );
  assert.strictEqual(
    textOf(doneRow(doc, republished), '.bghsa-done-meta'),
    `${republished} opened 2026-03-14 by prakleumas published 2026-07-20`,
    'the last publication on the timeline'
  );
  assert.strictEqual(
    shownIds(doc),
    [reopened, republished, once].join(' '),
    'ordered by those two endings, and not by the first of each'
  );
});

test('advisories that ended on one day are ordered by the time of day', async () => {
  // Rows sort by the full timestamp. Equal timestamps retain identifier order.
  const morning = ghsa('faaa');
  const evening = ghsa('fbbb');
  const alsoEvening = ghsa('fccc');

  /**
   * @param {string} ghsaId
   * @param {string} at
   * @returns {import('../src/done/corpus.js').CorpusMember}
   */
  const closedAt = (ghsaId, at) =>
    member({
      ghsaId,
      state: 'closed',
      openedAt: '2026-03-14T00:00:00Z',
      advisory: advisory({
        ghsaId,
        state: 'Closed',
        timeline: [event({ at, text: 'closed this as not planned' })],
      }),
    });

  const doc = await page(
    await corpusOf([
      closedAt(morning, '2026-08-02T01:00:00Z'),
      closedAt(evening, '2026-08-02T20:00:00Z'),
      closedAt(alsoEvening, '2026-08-02T20:00:00Z'),
    ])
  );

  assert.strictEqual(
    shownIds(doc),
    [evening, alsoEvening, morning].join(' '),
    'the later instant first, and the close it ties with after it by identifier'
  );
  assert.strictEqual(
    textOf(doneRow(doc, morning), '.bghsa-done-meta'),
    `${morning} opened 2026-03-14 by prakleumas closed 2026-08-02`,
    'the one day all three of them show'
  );
});

test('the completed list is ordered by the instant each advisory ended', async () => {
  const first = ghsa('daaa');
  const second = ghsa('dbbb');
  const third = ghsa('dccc');
  const noEvent = ghsa('dddd');
  const unread = ghsa('deee');

  /**
   * @param {string} ghsaId
   * @param {string} state
   * @param {string} at
   * @param {string} text
   * @returns {import('../src/done/corpus.js').CorpusMember}
   */
  const endedOn = (ghsaId, state, at, text) =>
    member({
      ghsaId,
      state: state.toLowerCase(),
      advisory: advisory({ ghsaId, state, timeline: [event({ at, text })] }),
    });

  const doc = await page(
    await corpusOf([
      endedOn(first, 'Closed', '2026-01-05T09:00:00Z', 'closed this as not planned'),
      endedOn(second, 'Published', '2026-04-09T09:00:00Z', 'published this advisory'),
      endedOn(third, 'Closed', '2026-08-02T09:00:00Z', 'closed this as not planned'),
      member({ ghsaId: noEvent, state: 'closed', advisory: advisory({ ghsaId: noEvent, state: 'Closed' }) }),
      member({ ghsaId: unread, state: 'closed' }),
    ])
  );

  assert.strictEqual(
    shownIds(doc),
    [third, second, first, noEvent, unread].join(' '),
    'the newest ending first, and the rows with none below them by identifier'
  );
});

test('both lists put the state and the observation in their last two cells', async () => {
  const closed = ghsa('cbcb');
  const doc = await page(await corpusOf([member({ ghsaId: closed, state: 'closed' })]));

  assert.deepStrictEqual(
    cellsOf(doneRow(doc, closed), 'done'),
    ['reason', 'state', 'observed'],
    'the completed row'
  );
  assert.deepStrictEqual(
    cellsOf(one(doc, `#${table.ROOT_ID} li.bghsa-list-row`), 'list'),
    ['state', 'observed'],
    'and the open row behind it'
  );
});

test('the severity chip stands on a published row and not on a closed one', async () => {
  const published = ghsa('ccce');
  const closed = ghsa('cccf');
  const doc = await page(
    await corpusOf([
      member({ ghsaId: published, state: 'published', severity: 'high', severityClass: 'Label--orange' }),
      member({ ghsaId: closed, state: 'closed', severity: 'high', severityClass: 'Label--orange' }),
    ])
  );

  assert.strictEqual(stateLine(doneRow(doc, published)), 'Published');
  assert.strictEqual(chipLine(doneRow(doc, published)), 'High');
  assert.deepStrictEqual(
    stateColors(doneRow(doc, closed)),
    ['Label--secondary bghsa-tone-done'],
    'a closed advisory reads purple'
  );
  assert.strictEqual(
    chipLine(doneRow(doc, closed)),
    '',
    'and carries no severity under its title'
  );
});

test('the reason control stands on a closed row and not on a published one', async () => {
  const closed = ghsa('cdcd');
  const published = ghsa('dcdc');
  const doc = await page(
    await corpusOf([
      member({
        ghsaId: closed,
        state: 'closed',
        advisory: advisory({ ref: { ...REF, ghsaId: closed }, ghsaId: closed, state: 'Closed' }),
      }),
      member({
        ghsaId: published,
        state: 'published',
        advisory: advisory({
          ref: { ...REF, ghsaId: published },
          ghsaId: published,
          state: 'Published',
        }),
      }),
    ])
  );

  assert.ok(
    doneRow(doc, closed).querySelector('select.bghsa-done-reason') !== null,
    'a closed row offers no reason to set'
  );
  assert.strictEqual(
    doneRow(doc, published).querySelector('.bghsa-done-closure'),
    null,
    'a published row carries a reason control'
  );
  assert.strictEqual(
    doneRow(doc, published).querySelector('button.bghsa-done-save'),
    null,
    'a published row carries a control that would write a reason'
  );
});

/**
 * @param {Document} doc
 * @param {string} facet
 * @returns {Element} The completed list's filter control for the facet.
 */
function filterIn(doc, facet) {
  return one(doc, `#${table.ROOT_ID} .bghsa-done-controls [${table.FACET_ATTRIBUTE}="${facet}"]`);
}

/**
 * @param {Element} control
 * @returns {Element[]} the items its menu offers, in the order it offers them.
 */
function itemNodes(control) {
  return Array.from(control.querySelectorAll(`[${table.VALUE_ATTRIBUTE}]`));
}

/**
 * @param {Element} control
 * @returns {string} The menu item labels as one line.
 */
function itemsOf(control) {
  return itemNodes(control)
    .map((item) => (item.textContent ?? '').trim())
    .join(' | ');
}

/**
 * @param {Document} doc
 * @param {string} facet
 * @param {string} value The selected value.
 * @returns {void}
 */
function pick(doc, facet, value) {
  for (const item of itemNodes(filterIn(doc, facet))) {
    if ((item.getAttribute(table.VALUE_ATTRIBUTE) ?? '') !== value) continue;
    /** @type {HTMLElement} */ (/** @type {unknown} */ (item)).click();
    return;
  }
  throw new Error(`the ${facet} filter offers no ${value === '' ? 'reset item' : value}`);
}

/**
 * @param {Document} doc
 * @returns {string} the identifiers the view is showing, in the order it shows
 *   them.
 */
function shownIds(doc) {
  return Array.from(doc.querySelectorAll(`#${view.ROOT_ID} li.bghsa-done-row`))
    .map((row) => row.getAttribute('data-bghsa-ghsa') ?? '')
    .join(' ');
}

/**
 * @param {string} ghsaId
 * @param {string} state
 * @param {string | null} reason
 * @returns {import('../src/common/parse-detail.js').ParsedDetail}
 */
function ended(ghsaId, state, reason) {
  return advisory({
    ref: { ...REF, ghsaId },
    ghsaId,
    state,
    comments:
      reason === null
        ? []
        : [
            comment({
              id: '31',
              author: 'samuelkarp',
              raw: JSON.stringify({
                betterGhsa: '1.0',
                seq: 1,
                by: 'samuelkarp',
                at: '2026-04-01T00:00:00Z',
                closure: { reason },
              }),
            }),
          ],
  });
}

test('the severity filter is over the published rows', async () => {
  // The severity filter applies to published advisories (REQUIREMENTS.md section 10).
  const high = ghsa('saaa');
  const low = ghsa('sbbb');
  const closed = ghsa('sccc');
  const doc = await page(
    await corpusOf([
      member({ ghsaId: high, state: 'published', severity: 'high' }),
      member({ ghsaId: low, state: 'published', severity: 'low' }),
      member({ ghsaId: closed, state: 'closed', severity: 'high' }),
    ])
  );

  assert.strictEqual(
    itemsOf(filterIn(doc, 'severity')),
    'Any | High | Low',
    'the filter offers the levels the published rows carry, highest first'
  );

  pick(doc, 'severity', 'High');
  assert.strictEqual(
    shownIds(doc),
    high,
    'a closed row carrying the same level was kept by it'
  );

  pick(doc, 'severity', 'Low');
  assert.strictEqual(shownIds(doc), low);

  pick(doc, 'severity', '');
  assert.strictEqual(shownIds(doc), [high, low, closed].join(' '));
});

test('the filters keep the rows they name and the count follows them', async () => {
  const first = ghsa('paaa');
  const second = ghsa('pbbb');
  const named = ghsa('xaaa');
  const bare = ghsa('xbbb');
  const unread = ghsa('xccc');
  const doc = await page(
    await corpusOf([
      member({ ghsaId: first, state: 'published', advisory: ended(first, 'Published', null) }),
      member({ ghsaId: second, state: 'published', advisory: ended(second, 'Published', null) }),
      member({ ghsaId: named, state: 'closed', advisory: ended(named, 'Closed', 'duplicate') }),
      member({ ghsaId: bare, state: 'closed', advisory: ended(bare, 'Closed', null) }),
      member({ ghsaId: unread, state: 'closed' }),
    ])
  );

  const count = `#${view.ROOT_ID} .bghsa-done-count`;
  assert.strictEqual(shownIds(doc), [first, second, named, bare, unread].sort().join(' '));
  assert.strictEqual(textOf(doc, count), '5 advisories', 'the header counts the whole list');

  assert.strictEqual(
    itemsOf(filterIn(doc, 'state')),
    'Any | Published | Closed',
    'the state filter offers the endings the rows are in'
  );
  assert.strictEqual(
    itemsOf(filterIn(doc, 'reason')),
    `Any | Duplicate | ${table.NO_VALUE}`,
    'the reason filter offers what the closed rows carry, and the absence of one'
  );

  pick(doc, 'state', 'Published');
  assert.strictEqual(shownIds(doc), [first, second].sort().join(' '));
  assert.strictEqual(
    textOf(doc, count),
    '2 of 5 advisories',
    'the header counts what the filters left'
  );

  pick(doc, 'state', 'Closed');
  assert.strictEqual(shownIds(doc), [named, bare, unread].sort().join(' '));

  pick(doc, 'state', '');
  assert.strictEqual(shownIds(doc), [first, second, named, bare, unread].sort().join(' '));
  assert.strictEqual(textOf(doc, count), '5 advisories');

  // The closure reason filter applies to closed advisories.
  // Unread rows pass every filter until a read supplies their values.
  pick(doc, 'reason', 'Duplicate');
  assert.strictEqual(shownIds(doc), [named, unread].sort().join(' '));

  pick(doc, 'reason', table.NO_VALUE);
  assert.strictEqual(
    shownIds(doc),
    [bare, unread].sort().join(' '),
    'the closed advisories a reason has still to be set on'
  );

  filterIn(doc, 'state').setAttribute('open', '');
  pick(doc, 'state', 'Closed');
  assert.ok(!filterIn(doc, 'state').hasAttribute('open'), 'the menu a value was picked in stayed open');
  assert.strictEqual(
    textOf(filterIn(doc, 'state'), 'summary'),
    'State: Closed',
    'the control reads the value it is holding the list to'
  );
  pick(doc, 'state', '');

  const reset = one(doc, `#${table.ROOT_ID} .bghsa-done-reset`);
  assert.strictEqual(reset.hasAttribute('disabled'), false, 'the reset is shut while a filter holds');
  /** @type {HTMLElement} */ (/** @type {unknown} */ (reset)).click();
  assert.strictEqual(shownIds(doc), [first, second, named, bare, unread].sort().join(' '));
  assert.ok(
    one(doc, `#${table.ROOT_ID} .bghsa-done-reset`).hasAttribute('disabled'),
    'the reset is offered from the list it goes back to'
  );
});

test('a list the filters keep no row of says so', async () => {
  const published = ghsa('qaaa');
  const closed = ghsa('qbbb');
  const doc = await page(
    await corpusOf([
      member({
        ghsaId: published,
        state: 'published',
        advisory: ended(published, 'Published', null),
      }),
      member({ ghsaId: closed, state: 'closed', advisory: ended(closed, 'Closed', 'duplicate') }),
    ])
  );

  pick(doc, 'state', 'Published');
  pick(doc, 'reason', 'Duplicate');
  assert.strictEqual(shownIds(doc), '', 'the filters kept a row neither names');
  assert.strictEqual(
    textOf(doc, `#${view.ROOT_ID} .bghsa-done-empty`),
    table.EMPTY_TEXT,
    'the words the table uses for a filter that kept nothing'
  );
});

test("the completed filters sit on the bar with the open list's", async () => {
  const doc = await page(await corpusOf([member({ ghsaId: ghsa('taaa'), state: 'closed' })]));
  const bar = one(doc, `#${table.ROOT_ID} .bghsa-list-bar`);
  assert.ok(bar.querySelector('.bghsa-list-controls') !== null, "the open list's filters left the bar");
  assert.ok(bar.querySelector('.bghsa-done-controls') !== null, 'the completed filters are not on the bar');
  assert.strictEqual(
    doc.querySelector(`#${view.ROOT_ID} .bghsa-done-controls`),
    null,
    'the completed filters are inside the view the draw replaces'
  );

  /**
   * @param {string} selector
   * @returns {boolean} whether that control set is in view.
   */
  const shows = (selector) =>
    !one(doc, `#${table.ROOT_ID} ${selector}`).classList.contains(table.HIDDEN_CLASS);

  assert.deepStrictEqual(
    [shows('.bghsa-list-controls'), shows('.bghsa-done-controls')],
    [true, false],
    'the table is showing'
  );
  table.setViewMode(doc, view.MODE);
  table.applyVisibility(doc);
  assert.deepStrictEqual(
    [shows('.bghsa-list-controls'), shows('.bghsa-done-controls')],
    [false, true],
    'the completed view is showing'
  );
  table.setViewMode(doc, table.VIEW_NATIVE);
  table.applyVisibility(doc);
  assert.deepStrictEqual(
    [shows('.bghsa-list-controls'), shows('.bghsa-done-controls')],
    [false, false],
    "GitHub's own view is showing"
  );
  table.setViewMode(doc, table.VIEW_TABLE);
  table.applyVisibility(doc);

  // Both lists share a controls root. Updating one list must preserve the other's filters.
  const offered = itemsOf(filterIn(doc, 'state'));
  const read = parseDetail.parseDetail(document(fixture('triage-thread.html')));
  assert.ok(read !== null, 'the fixture reads as an advisory');
  await table.applyEntry(doc, TRIAGE_ID, { record: read, observedAt: clockAt, state: 'triage' });
  assert.strictEqual(
    itemsOf(filterIn(doc, 'state')),
    offered,
    "the completed view's State filter was filled with the table's own values"
  );
  assert.strictEqual(offered, 'Any | Closed', `the completed states offered: ${offered}`);
});

test('a read landing leaves the filter under the maintainer alone', async () => {
  const read = ghsa('raaa');
  const arriving = ghsa('rbbb');
  const doc = await page(
    await corpusOf([
      member({ ghsaId: read, state: 'closed', advisory: ended(read, 'Closed', null) }),
      member({ ghsaId: arriving, state: 'closed' }),
    ])
  );

  const before = filterIn(doc, 'reason');
  const item = one(before, `[${table.VALUE_ATTRIBUTE}]`);
  before.setAttribute('open', '');
  view.draw(doc);

  const after = filterIn(doc, 'reason');
  assert.strictEqual(after, before, 'the draw built the control again under the maintainer');
  assert.strictEqual(
    one(after, `[${table.VALUE_ATTRIBUTE}]`),
    item,
    'the draw built the items of a menu nothing changed again'
  );
  assert.ok(after.hasAttribute('open'), 'the draw shut a menu that was open');
  assert.strictEqual(itemsOf(after), `Any | ${table.NO_VALUE}`);

  // Update menu items while preserving the open control.
  const held = /** @type {import('../src/done/corpus.js').Corpus} */ (view.stateOf(doc).corpus);
  const landed = /** @type {import('../src/done/corpus.js').CorpusMember} */ (
    view.memberOf(held, arriving)
  );
  landed.advisory = ended(arriving, 'Closed', 'duplicate');
  held.unread = [];
  view.draw(doc);

  assert.strictEqual(
    itemsOf(filterIn(doc, 'reason')),
    `Any | Duplicate | ${table.NO_VALUE}`,
    'the value the read turned up is offered'
  );
  assert.strictEqual(filterIn(doc, 'reason'), before, 'and the control it is offered in is the same one');
  assert.ok(filterIn(doc, 'reason').hasAttribute('open'), 'which is still open');
});

test('the observed cell reads the same words the list rows read', async () => {
  const unread = ghsa('dddd');
  const read = ghsa('dddf');
  const doc = await page(
    await corpusOf([
      member({ ghsaId: unread, state: 'closed' }),
      member({
        ghsaId: read,
        state: 'published',
        advisory: advisory({ ref: { ...REF, ghsaId: read }, ghsaId: read, state: 'Published' }),
      }),
    ])
  );

  const cell = '.bghsa-done-observed';
  assert.strictEqual(
    textOf(doneRow(doc, unread), cell),
    'Not read',
    'a row no advisory read backs says so in the words the table uses'
  );
  const seen = textOf(doneRow(doc, read), cell);
  assert.ok(seen.startsWith('Observed '), `the read row reads: ${seen}`);
  assert.strictEqual(
    seen,
    table.observedTextOf({ read: true, observedAt: Date.parse('2026-08-27T09:00:00Z') }),
    'and it is built by the same function the list rows are'
  );
});

test('the header says a list will stay short when nothing is filling it', async () => {
  const members = [member({ ghsaId: ghsa('eeff'), state: 'closed', severity: 'high' })];
  const header = `#${view.ROOT_ID} .bghsa-done-header span.Label`;

  // An incomplete corpus can report running after its collection has stopped.
  const doc = await page(corpusOf(members, { complete: false, running: true }));
  assert.deepStrictEqual(textsOf(doc, header), ['Failed to load all advisories']);

  view.setState(doc, { corpus: corpusOf(members, { complete: false, running: false }) });
  view.draw(doc);
  assert.deepStrictEqual(textsOf(doc, header), ['Failed to load all advisories']);

  view.setState(doc, { corpus: corpusOf(members, { complete: true, running: false }) });
  view.draw(doc);
  assert.deepStrictEqual(textsOf(doc, header), []);
});

test('the header counts what a running crawl has still to read', async () => {
  const ids = [ghsa('vaaa'), ghsa('vbbb'), ghsa('vccc')];
  const base = `/${REF.owner}/${REF.repo}/security/advisories`;
  pages[`${base}?state=published`] = listHtml({
    state: 'published',
    ids,
    counts: { published: 3, closed: 0 },
  });
  pages[`${base}?state=closed`] = listHtml({
    state: 'closed',
    ids: [],
    counts: { published: 3, closed: 0 },
  });
  for (const id of ids) {
    pages[detailUrl(id)] = detailHtml({
      ghsaId: id,
      state: 'Published',
      reportedAt: '2026-03-02T00:00:00Z',
    });
  }
  await cache.clear();
  const doc = await page();
  /** @type {string[]} */
  const said = [];
  const record = async () => {
    said.push(textsOf(doc, `#${view.ROOT_ID} .bghsa-done-header span.Label`).join('+'));
  };
  during[`${base}?state=published`] = record;
  during[`${base}?state=closed`] = record;
  for (const id of ids) during[detailUrl(id)] = record;
  await view.collect(doc, QUEUE_OPTIONS);

  // The header reports the lists being walked, then the advisory reads left,
  // the one in flight included.
  assert.deepStrictEqual(said, [
    table.WALKING_TEXT,
    table.WALKING_TEXT,
    'Loading (3 left)...',
    'Loading (2 left)...',
    'Loading (1 left)...',
  ]);
  assert.deepStrictEqual(
    textsOf(doc, `#${view.ROOT_ID} .bghsa-done-header span.Label`),
    [],
    'the header still says the crawl is running'
  );
});

test('the header counts its own reads while the queue holds open ones', async () => {
  const done = [ghsa('yaaa'), ghsa('ybbb')];
  const open = [ghsa('zaaa'), ghsa('zbbb'), ghsa('zccc')];
  const base = `/${REF.owner}/${REF.repo}/security/advisories`;
  pages[`${base}?state=published`] = listHtml({
    state: 'published',
    ids: done,
    counts: { published: 2, closed: 0 },
  });
  pages[`${base}?state=closed`] = listHtml({ state: 'closed', ids: [], counts: { published: 2, closed: 0 } });
  for (const id of [...done, ...open]) {
    pages[detailUrl(id)] = detailHtml({
      ghsaId: id,
      state: 'Published',
      reportedAt: '2026-03-02T00:00:00Z',
    });
  }
  await cache.clear();
  const doc = await page();
  const { queue } = table.queueFor(REF, QUEUE_OPTIONS);

  /** @type {string[]} */
  const said = [];
  const record = async () => {
    said.push(textsOf(doc, `#${view.ROOT_ID} .bghsa-done-header span.Label`).join('+'));
  };
  during[detailUrl(done[0] ?? '')] = async () => {
    await queue.add([...open]);
    await record();
  };
  for (const id of [done[1], ...open]) during[detailUrl(id ?? '')] = record;

  await view.collect(doc, QUEUE_OPTIONS);

  // The collection ends once its own advisories are read, and the open
  // advisories read after it draw no chip here.
  await queue.run();
  assert.deepStrictEqual(said, ['Loading (2 left)...', 'Loading (1 left)...', '', '', '']);
  assert.deepStrictEqual(
    textsOf(doc, `#${view.ROOT_ID} .bghsa-done-header span.Label`),
    [],
    'the header still says the collection is running'
  );
});

test('the header stops saying it is loading when the collection is put down', async () => {
  // A render during a frame replacement can stop collection.
  // The header must reflect that stop when the list returns.
  const ids = [ghsa('haaa'), ghsa('hbbb'), ghsa('hccc')];
  const base = `/${REF.owner}/${REF.repo}/security/advisories`;
  pages[`${base}?state=published`] = listHtml({
    state: 'published',
    ids,
    counts: { published: 3, closed: 0 },
  });
  pages[`${base}?state=closed`] = listHtml({ state: 'closed', ids: [], counts: { published: 3 } });
  for (const id of ids) {
    pages[detailUrl(id)] = detailHtml({
      ghsaId: id,
      state: 'Published',
      reportedAt: '2026-03-02T00:00:00Z',
    });
  }
  await cache.clear();

  const doc = await page();
  const held = one(doc, '#repo-content-turbo-frame').innerHTML;
  doneToggle(doc).click();

  during[detailUrl(ids[1] ?? '')] = async () => {
    one(doc, '#repo-content-turbo-frame').innerHTML = '';
    await table.render(doc);
    table.ensureRefresh(doc, QUEUE_OPTIONS);
    one(doc, '#repo-content-turbo-frame').innerHTML = held;
    await table.render(doc);
  };

  await view.collect(doc, QUEUE_OPTIONS);
  const status = `#${view.ROOT_ID} .bghsa-done-header span.Label`;
  assert.deepStrictEqual(
    textsOf(doc, status),
    [],
    'the header says a collection is running after it was put down'
  );
  assert.strictEqual(view.stateOf(doc).reading, false, 'the view holds a collection that is gone');

  const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
  await queue.load();
  await queue.run();
});

test('the header stands from the ask and counts its own work while the walk waits', async () => {
  // The completed-list crawl waits behind queued open-list reads. Its
  // header says it is loading while those reads finish, and counts only
  // its own advisories.
  const open = [ghsa('kaaa'), ghsa('kbbb'), ghsa('kccc'), ghsa('kddd')];
  const done = [ghsa('laaa')];
  const base = `/${REF.owner}/${REF.repo}/security/advisories`;
  pages[`${base}?state=published`] = listHtml({ state: 'published', ids: done, counts: { published: 1 } });
  pages[`${base}?state=closed`] = listHtml({ state: 'closed', ids: [], counts: { published: 1 } });
  for (const id of [...open, ...done]) {
    pages[detailUrl(id)] = detailHtml({ ghsaId: id, state: 'Published', reportedAt: '2026-03-02T00:00:00Z' });
  }
  await cache.clear();
  const doc = await page();
  const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
  await queue.load();
  await queue.add([...open]);

  /** @type {string[]} */
  const said = [];
  /** @param {string} at @returns {void} */
  const record = (at) => {
    const chip = textsOf(doc, `#${view.ROOT_ID} .bghsa-done-header span.Label`).join('+');
    const rows = doc.querySelectorAll(`#${view.ROOT_ID} li.bghsa-done-row`).length;
    const held = view.stateOf(doc).corpus;
    said.push(`${at}: ${chip === '' ? 'no chip' : chip} rows=${rows} corpus=${held === null ? 'null' : held.members.length}`);
  };
  open.forEach((id, at) => {
    during[detailUrl(id)] = async () => record(`open read ${at + 1}`);
  });
  during[detailUrl(done[0] ?? '')] = async () => record('its own read');
  during[`${base}?state=published`] = async () => record('its own walk');

  const refreshing = queue.run();
  doneToggle(doc).click();
  record('the ask');
  await view.collect(doc, QUEUE_OPTIONS);
  await refreshing;
  record('the end');

  assert.deepStrictEqual(said, [
    'the ask: Loading... rows=0 corpus=null',
    'open read 1: Loading... rows=0 corpus=null',
    'open read 2: Loading... rows=0 corpus=null',
    'open read 3: Loading... rows=0 corpus=null',
    'open read 4: Loading... rows=0 corpus=null',
    'its own walk: Loading... rows=0 corpus=null',
    'its own read: Loading (1 left)... rows=1 corpus=1',
    'the end: no chip rows=1 corpus=1',
  ]);
});

test('the count carries the read the queue has in flight', async () => {
  // The count includes the completed advisory in flight and the one waiting,
  // and none of the open advisories read before them.
  const open = [ghsa('faaa'), ghsa('fbbb'), ghsa('fccc')];
  const held = ghsa('gaaa');
  const waiting = ghsa('gbbb');
  const base = `/${REF.owner}/${REF.repo}/security/advisories`;
  pages[`${base}?state=published`] = listHtml({
    state: 'published',
    ids: [held, waiting],
    counts: { published: 2 },
  });
  pages[`${base}?state=closed`] = listHtml({ state: 'closed', ids: [], counts: { published: 2 } });
  for (const id of [...open, held, waiting]) {
    pages[detailUrl(id)] = detailHtml({
      ghsaId: id,
      state: 'Published',
      reportedAt: '2026-03-02T00:00:00Z',
    });
  }
  await cache.clear();
  const doc = await page();
  const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
  await queue.load();
  await queue.add([...open]);

  /** @type {string[]} */
  const said = [];
  const record = async () => {
    said.push(textsOf(doc, `#${view.ROOT_ID} .bghsa-done-header span.Label`).join('+'));
  };
  during[detailUrl(open[0] ?? '')] = async () => {
    doneToggle(doc).click();
    await record();
  };
  // Draw the view again as the request goes out, after the queue took the
  // advisory from pending.
  during[detailUrl(held)] = async () => {
    view.draw(doc);
    await record();
  };

  const refreshing = queue.run();
  await view.collect(doc, QUEUE_OPTIONS);
  await refreshing;

  assert.deepStrictEqual(
    said,
    [table.WALKING_TEXT, 'Loading (2 left)...'],
    'the count took in an open read, or left out the read in flight'
  );
});

test('the list reads as loading until the first page of the walk lands', async () => {
  const doc = await page();
  view.setState(doc, { corpus: null, ref: REF, reading: true });
  view.draw(doc);
  assert.strictEqual(textOf(doc, `#${view.ROOT_ID} .bghsa-done-empty`), 'Loading...');

  view.setState(doc, { corpus: corpusOf([]), reading: false });
  view.draw(doc);
  assert.strictEqual(textOf(doc, `#${view.ROOT_ID} .bghsa-done-empty`), 'Not found');
  view.setState(doc, { corpus: null, ref: null });
});

/**
 * @param {{ id: string, author: string, raw?: string }} fields
 * @returns {import('../src/common/parse-detail.js').ParsedComment}
 */
function comment(fields) {
  return {
    id: fields.id,
    elementId: `advisory-comment-${fields.id}`,
    author: fields.author,
    role: 'Member',
    roles: ['Member'],
    at: '2026-04-01T00:00:00Z',
    trusted: true,
    text: '',
    stateComment: fields.raw === undefined ? null : schema.readSnapshot(fields.raw),
  };
}

test('the reason an advisory carries is the reason its row shows', async () => {
  const closed = ghsa('gghh');
  const held = advisory({
    ref: { ...REF, ghsaId: closed },
    ghsaId: closed,
    state: 'Closed',
    comments: [
      comment({
        id: '77',
        author: 'samuelkarp',
        raw: JSON.stringify({
          betterGhsa: '1.0',
          seq: 1,
          by: 'samuelkarp',
          at: '2026-04-01T00:00:00Z',
          closure: { reason: 'not reproducible' },
        }),
      }),
    ],
  });
  const corpus = corpusOf([member({ ghsaId: closed, state: 'closed', advisory: held })]);

  assert.strictEqual(
    view.rowsOf(corpus).find((row) => row.ghsaId === closed)?.closureReason,
    'not reproducible',
    'the row the view builds carries no reason off the advisory'
  );

  const doc = await page(corpus);
  const control = one(doneRow(doc, closed), 'select.bghsa-done-reason');
  const chosen = Array.from(control.querySelectorAll('option'))
    .filter((option) => option.hasAttribute('selected'))
    .map((option) => option.getAttribute('value'));
  assert.deepStrictEqual(chosen, ['not reproducible'], 'the control shows another reason');
});

test('a row says what its advisory duplicates, and links it where it can', async () => {
  const linked = ghsa('dupa');
  const loose = ghsa('dupb');
  const pulled = ghsa('dupc');

  /**
   * @param {string} ghsaId
   * @param {string} duplicateOf
   * @returns {import('../src/done/corpus.js').CorpusMember}
   */
  const closedAs = (ghsaId, duplicateOf) =>
    member({
      ghsaId,
      state: 'closed',
      advisory: advisory({
        ref: { ...REF, ghsaId },
        ghsaId,
        state: 'Closed',
        comments: [
          comment({
            id: '81',
            author: 'samuelkarp',
            raw: JSON.stringify({
              betterGhsa: '1.0',
              seq: 1,
              by: 'samuelkarp',
              at: '2026-04-01T00:00:00Z',
              closure: { reason: 'duplicate', duplicateOf },
            }),
          }),
        ],
      }),
    });

  const corpus = corpusOf([
    closedAs(linked, 'GHSA-cm76-qm8v-3j95'),
    closedAs(loose, 'the one <prakleumas> filed last March'),
    closedAs(pulled, 'https://github.com/containerd/containerd/pull/13327'),
  ]);
  assert.strictEqual(
    view.rowsOf(corpus).find((row) => row.ghsaId === linked)?.closureDuplicateOf,
    'GHSA-cm76-qm8v-3j95',
    'the row the view builds carries nothing off the advisory'
  );

  const doc = await page(corpus);
  const pointer = one(doneRow(doc, linked), '.bghsa-done-duplicate');
  assert.strictEqual(pointer.textContent?.trim(), 'of GHSA-cm76-qm8v-3j95');
  assert.strictEqual(
    one(pointer, 'a').getAttribute('href'),
    `/${REF.owner}/${REF.repo}/security/advisories/GHSA-cm76-qm8v-3j95`
  );

  const plain = one(doneRow(doc, loose), '.bghsa-done-duplicate');
  assert.strictEqual(plain.textContent?.trim(), 'of the one prakleumas filed last March');
  assert.strictEqual(
    plain.querySelector('a'),
    null,
    'a value nobody can interpret stands as the text it is'
  );

  const pull = one(doneRow(doc, pulled), '.bghsa-done-duplicate');
  assert.strictEqual(pull.textContent?.trim(), 'of containerd/containerd#13327');
  assert.strictEqual(
    one(pull, 'a').getAttribute('href'),
    '/containerd/containerd/pull/13327'
  );
});

test('the duplicate pointer stands under the reason control', async () => {
  // Place the duplicate pointer below the control to preserve closure-column alignment.
  const closed = ghsa('dupd');
  const doc = await page(
    await corpusOf([
      member({
        ghsaId: closed,
        state: 'closed',
        advisory: advisory({
          ref: { ...REF, ghsaId: closed },
          ghsaId: closed,
          state: 'Closed',
          comments: [
            comment({
              id: '82',
              author: 'samuelkarp',
              raw: JSON.stringify({
                betterGhsa: '1.0',
                seq: 1,
                by: 'samuelkarp',
                at: '2026-04-01T00:00:00Z',
                closure: { reason: 'duplicate', duplicateOf: 'GHSA-cm76-qm8v-3j95' },
              }),
            }),
          ],
        }),
      }),
    ])
  );

  const closure = one(doneRow(doc, closed), '.bghsa-done-closure');
  assert.deepStrictEqual(
    Array.from(closure.children).map((child) => child.getAttribute('class')),
    [
      'd-flex flex-items-center bghsa-done-closure-controls',
      'mt-1 text-small bghsa-done-duplicate-line',
    ],
    'the closure cell is the controls on one line and the pointer under them'
  );
  const controls = one(closure, '.bghsa-done-closure-controls');
  assert.ok(
    controls.querySelector('select.bghsa-done-reason') !== null &&
      controls.querySelector('button.bghsa-done-save') !== null,
    'the select and Save share the first line'
  );
  assert.strictEqual(
    controls.querySelector('.bghsa-done-duplicate'),
    null,
    'the pointer stands on a line of its own'
  );
  // Unbroken duplicate text must wrap within the control width.
  assert.ok(
    view.STYLE_TEXT.includes('.bghsa-done-duplicate-line {') &&
      view.STYLE_TEXT.includes('max-width: 12rem') &&
      view.STYLE_TEXT.includes('overflow-wrap: anywhere'),
    'no rule bounds the pointer line'
  );
});

test('the option for an advisory carrying no reason reads blank', async () => {
  const closed = ghsa('ubbb');
  const doc = await page(
    await corpusOf([
      member({
        ghsaId: closed,
        state: 'closed',
        advisory: advisory({ ref: { ...REF, ghsaId: closed }, ghsaId: closed, state: 'Closed' }),
      }),
    ])
  );

  const control = one(doneRow(doc, closed), 'select.bghsa-done-reason');
  const empty = one(control, 'option[value=""]');
  assert.strictEqual(empty.textContent, '', 'the option for no reason reads words of its own');
  assert.ok(empty.hasAttribute('selected'), 'a row nobody has set a reason on shows another option');
  assert.strictEqual(
    control.getAttribute('aria-label'),
    'Closure reason',
    'the control a reader cannot see is unnamed'
  );
});

test('an advisory this view reads teaches the owner and backport pickers', async () => {
  // Crawled advisories supply observed members and release branches for the editor.
  members.clear();
  branches.clear();
  const read = parseDetail.parseDetail(document(fixture('triage-thread.html')));
  assert.ok(read !== null, 'the fixture reads as an advisory');
  const held = await cachedCorpus([{ ghsaId: TRIAGE_ID, state: 'closed', record: read }]);
  const built = view.memberOf(held, TRIAGE_ID)?.advisory ?? null;
  assert.ok(built !== null, 'the cached entry read back as an advisory');
  const key = edit.keyOf(built);
  const doc = await page(held);
  try {
    assert.deepStrictEqual(members.known(REF), [], 'a row drawn is not an advisory read');

    choose(one(doneRow(doc, TRIAGE_ID), 'select.bghsa-done-reason'), 'not a vulnerability');
    await settled();
    assert.deepStrictEqual(
      members.known(REF),
      ['samuelkarp'],
      'the member badges on this advisory were dropped'
    );
    assert.deepStrictEqual(
      branches.known(REF),
      ['release/1.0'],
      'the release branches this advisory names were dropped'
    );
  } finally {
    edit.edits.delete(key);
    members.clear();
    branches.clear();
  }
});

test('a closure reason picked here and put back leaves nothing staged', async () => {
  const read = parseDetail.parseDetail(document(fixture('triage-thread.html')));
  assert.ok(read !== null, 'the fixture reads as an advisory');
  const held = await cachedCorpus([{ ghsaId: TRIAGE_ID, state: 'closed', record: read }]);
  const built = view.memberOf(held, TRIAGE_ID)?.advisory ?? null;
  assert.ok(built !== null, 'the cached entry read back as an advisory');
  const key = edit.keyOf(built);
  const doc = await page(held);
  const row = doneRow(doc, TRIAGE_ID);
  const control = one(row, 'select.bghsa-done-reason');
  const save = one(row, 'button.bghsa-done-save');
  assert.ok(save.hasAttribute('disabled'), 'Save is offered before the select moves');

  choose(control, 'not a vulnerability');
  await settled();
  assert.strictEqual(edit.editsFor(key).closureReason, 'not a vulnerability');
  assert.strictEqual(edit.anyPending(), true, 'a reason picked here is not unsaved work');
  assert.ok(!save.hasAttribute('disabled'), 'Save stayed shut after the select moved');
  assert.strictEqual(save.getAttribute('aria-disabled'), null);

  choose(control, '');
  await settled();
  assert.strictEqual(
    edit.editsFor(key).closureReason,
    undefined,
    'a reason put back where it started stayed staged'
  );
  assert.strictEqual(edit.anyPending(), false, 'a reason put back where it started warns on leaving');
  assert.ok(
    save.hasAttribute('disabled'),
    'Save is still offered with the select back where it started'
  );
  assert.strictEqual(save.getAttribute('aria-disabled'), 'true');
  edit.edits.delete(key);
});

test('a closure reason set here goes out through the stored write path', async () => {
  const read = parseDetail.parseDetail(document(fixture('triage-thread.html')));
  assert.ok(read !== null && read.ref !== null, 'the fixture reads as an advisory');
  const held = await cachedCorpus([{ ghsaId: TRIAGE_ID, state: 'closed', record: read }]);
  const built = view.memberOf(held, TRIAGE_ID)?.advisory ?? null;
  assert.ok(built !== null, 'the cached entry read back as an advisory');
  assert.notStrictEqual(built, read, 'the member carries the read back, not the parse');
  assert.strictEqual(built.ref?.owner, REF.owner, 'which names the repository it is on');
  assert.strictEqual(built.ref?.ghsaId, TRIAGE_ID, 'and the advisory it is of');
  const doc = await page(held);

  const row = doneRow(doc, TRIAGE_ID);
  const control = one(row, 'select.bghsa-done-reason');
  const save = one(row, 'button.bghsa-done-save');
  assert.ok(
    save.hasAttribute('disabled'),
    'Save is offered on a row whose reason nobody has picked'
  );
  assert.deepStrictEqual(
    Array.from(control.querySelectorAll('option')).map((node) => node.getAttribute('value')),
    ['', ...schema.CLOSURE_REASONS],
    'the control offers the reasons the schema knows'
  );

  choose(control, 'not a vulnerability');
  await settled();
  assert.ok(
    !save.hasAttribute('disabled'),
    'a member the cache backs cannot be written from here once its reason moves'
  );

  /** @type {import('../src/detail/edit.js').EditorContext[]} */
  const saved = [];
  /** @type {() => void} */
  let landed = () => {};
  const asked = new Promise((resolve) => {
    landed = () => resolve(undefined);
  });
  const realSave = edit.save;
  edit.save = async (context) => {
    saved.push(context);
    landed();
    return {
      ok: true,
      reason: null,
      status: 200,
      message: 'saved',
      snapshot: null,
      merged: null,
      advisory: null,
      readAt: null,
    };
  };
  try {
    /** @type {HTMLElement} */ (/** @type {unknown} */ (save)).click();
    await Promise.race([
      asked,
      new Promise((_, reject) => setTimeout(() => reject(new Error('no save was asked for')), 2000)),
    ]);
  } finally {
    edit.save = realSave;
  }

  assert.strictEqual(saved.length, 1, 'the press went to the editing store, not to a writer here');
  const context = /** @type {import('../src/detail/edit.js').EditorContext} */ (saved[0]);
  assert.strictEqual(context.advisory, built, 'the save is against the advisory the view holds');
  const key = edit.keyOf(built);
  assert.strictEqual(
    key,
    `${REF.owner}/${REF.repo}/${TRIAGE_ID}`.toLowerCase(),
    'staged under the key the detail panel uses, so one advisory has one entry'
  );
  assert.strictEqual(edit.editsFor(key).closureReason, 'not a vulnerability');
  assert.deepStrictEqual(
    edit.changesOf(context.tracking, context.fingerprints, edit.editsFor(key), {
      by: 'samuelkarp',
      at: '2026-08-27T12:00:00Z',
    }),
    { closure: { reason: 'not a vulnerability' } }
  );
  edit.edits.delete(key);
});

test('a reason a maintainer sets reaches GitHub as a state comment', async () => {
  const page_html = fixture('triage-thread.html');
  const read = parseDetail.parseDetail(document(page_html));
  assert.ok(read !== null, 'the fixture reads as an advisory');
  const held = await cachedCorpus([{ ghsaId: TRIAGE_ID, state: 'closed', record: read }]);
  const built = view.memberOf(held, TRIAGE_ID)?.advisory ?? null;
  assert.ok(built !== null, 'the cached entry read back as an advisory');
  const doc = await page(held);

  /** @type {URLSearchParams[]} */
  const posted = [];
  const outcome = await view.setReason(doc, TRIAGE_ID, 'out of scope', {
    fetch: async (_url, init) => {
      if ((init.method ?? 'GET') === 'GET') return { status: 200, text: async () => page_html };
      const body = /** @type {URLSearchParams} */ (/** @type {unknown} */ (init.body));
      posted.push(body);
      const markdown = body.get('body') ?? body.get(write.EDIT_BODY_FIELD) ?? '';
      const marker = /`([^`\n]+)`/.exec(markdown)?.[1] ?? '';
      const fence = /```json\n([\s\S]*?)\n```/.exec(markdown)?.[1] ?? '';
      const escape = /** @param {string} value */ (value) =>
        value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return {
        status: 200,
        text: async () =>
          '<!doctype html><html><body>' +
          '<div class="comment-body markdown-body js-comment-body"><details>' +
          `<summary>${schema.STATE_COMMENT_SUMMARY}</summary>` +
          `<p><code>${escape(marker)}</code></p>` +
          `<div class="highlight highlight-source-json"><pre>${escape(fence)}</pre></div>` +
          '</details></div></body></html>',
      };
    },
    parseDocument: (html) => document(html),
  });

  assert.ok(outcome !== null && outcome.ok, `the write: ${outcome?.message}`);
  assert.strictEqual(posted.length, 1, 'one comment went out');
  const markdown = posted[0]?.get('body') ?? posted[0]?.get(write.EDIT_BODY_FIELD) ?? '';
  const snapshot = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(markdown)?.[1] ?? '{}');
  assert.deepStrictEqual(
    snapshot.closure,
    { reason: 'out of scope' },
    `the snapshot GitHub was sent: ${markdown}`
  );

  const shown = Array.from(
    one(doneRow(doc, TRIAGE_ID), 'select.bghsa-done-reason').querySelectorAll('option')
  )
    .filter((option) => option.hasAttribute('selected'))
    .map((option) => option.getAttribute('value'));
  assert.deepStrictEqual(shown, ['out of scope'], 'the control shows the reason the save wrote');

  edit.edits.delete(edit.keyOf(built));
  edit.written.delete(edit.keyOf(built));
  edit.results.delete(edit.keyOf(built));
});

test('the closure controls are held still while a save is out', async () => {
  const read = parseDetail.parseDetail(document(fixture('triage-thread.html')));
  assert.ok(read !== null, 'the fixture reads as an advisory');
  const held = await cachedCorpus([{ ghsaId: TRIAGE_ID, state: 'closed', record: read }]);
  const doc = await page(held);

  /** @type {() => void} */
  let land = () => {};
  const landed = new Promise((resolve) => {
    land = () => resolve(undefined);
  });
  /** @type {import('../src/detail/edit.js').EditorContext[]} */
  const saved = [];
  const realSave = edit.save;
  edit.save = async (context) => {
    saved.push(context);
    await landed;
    return {
      ok: true,
      reason: null,
      status: 200,
      message: 'saved',
      snapshot: null,
      merged: null,
      advisory: null,
      readAt: null,
    };
  };
  try {
    const flight = view.setReason(doc, TRIAGE_ID, 'out of scope');

    const during = doneRow(doc, TRIAGE_ID);
    assert.ok(
      one(during, 'select.bghsa-done-reason').hasAttribute('disabled'),
      'the reason could be changed under the write carrying it'
    );
    assert.ok(
      one(during, 'button.bghsa-done-save').hasAttribute('disabled'),
      'a second press could land on the write in flight'
    );
    assert.strictEqual(textOf(during, '.bghsa-done-note'), 'Saving...');

    assert.strictEqual(
      await view.setReason(doc, TRIAGE_ID, 'not a vulnerability'),
      null,
      'a second save went out while the first was in flight'
    );

    land();
    const outcome = await flight;
    assert.ok(outcome !== null && outcome.ok, 'the save did not land');
    assert.strictEqual(saved.length, 1, 'more than one save went out');
  } finally {
    edit.save = realSave;
  }

  const after = doneRow(doc, TRIAGE_ID);
  assert.ok(
    !one(after, 'select.bghsa-done-reason').hasAttribute('disabled'),
    'the flight kept the control it took'
  );
  assert.ok(
    !one(after, 'button.bghsa-done-save').hasAttribute('disabled'),
    'the flight kept the button it took'
  );
  edit.edits.delete(edit.keyOf(/** @type {NonNullable<typeof read>} */ (read)));
  edit.results.delete(edit.keyOf(/** @type {NonNullable<typeof read>} */ (read)));
});

test('a press that changes no reason writes nothing and draws no note', async () => {
  const page_html = fixture('triage-thread.html');
  const read = parseDetail.parseDetail(document(page_html));
  assert.ok(read !== null, 'the fixture reads as an advisory');
  const held = await cachedCorpus([{ ghsaId: TRIAGE_ID, state: 'closed', record: read }]);
  const doc = await page(held);
  const stored = view.rowsOf(held).find((row) => row.ghsaId === TRIAGE_ID)?.closureReason ?? null;

  /** @type {string[]} */
  const calls = [];
  const outcome = await view.setReason(doc, TRIAGE_ID, stored, {
    fetch: async (_url, init) => {
      calls.push(init.method ?? 'GET');
      return { status: 200, text: async () => page_html };
    },
    parseDocument: (html) => document(html),
  });

  assert.ok(
    one(doneRow(doc, TRIAGE_ID), 'button.bghsa-done-save').hasAttribute('disabled'),
    'Save is offered on a row whose reason nobody moved'
  );
  assert.ok(outcome !== null && outcome.ok === false, 'a save with no change was taken');
  assert.strictEqual(outcome.reason, 'unchanged');
  assert.strictEqual(outcome.message, '');
  assert.strictEqual(calls.length, 0, 'a save with no change reached GitHub');
  assert.strictEqual(
    doneRow(doc, TRIAGE_ID).querySelector('.bghsa-done-note'),
    null,
    'the row drew a note with nothing in it'
  );
  edit.results.delete(edit.keyOf(read));
});

test('an advisory nothing has read takes no reason and says why', async () => {
  const doc = await page(await cachedCorpus([{ ghsaId: ghsa('iiii'), state: 'closed' }]));
  const row = doneRow(doc, ghsa('iiii'));
  assert.ok(
    one(row, 'button.bghsa-done-save').hasAttribute('disabled'),
    'the control cannot write what nothing has read'
  );

  const outcome = await view.setReason(doc, ghsa('iiii'), 'out of scope');
  assert.strictEqual(outcome, null, 'nothing was written');
  assert.strictEqual(
    textOf(doneRow(doc, ghsa('iiii')), '.bghsa-done-note'),
    'Error: cannot set reason'
  );
  view.notes.clear();
});

test('the done view walks the lists once per page load and rereads nothing fresh', async () => {
  const published = [ghsa('kkkk'), ghsa('llll')];
  const closed = [ghsa('mmmm')];
  const added = ghsa('nnnn');
  const base = `/${REF.owner}/${REF.repo}/security/advisories`;
  pages[`${base}?state=published`] = listHtml({
    state: 'published',
    ids: published,
    counts: { published: 2, closed: 1 },
  });
  pages[`${base}?state=closed`] = listHtml({
    state: 'closed',
    ids: closed,
    counts: { published: 2, closed: 1 },
  });
  for (const id of [...published, added]) {
    pages[detailUrl(id)] = detailHtml({
      ghsaId: id,
      state: 'Published',
      reportedAt: '2026-03-02T00:00:00Z',
    });
  }
  for (const id of closed) {
    pages[detailUrl(id)] = detailHtml({
      ghsaId: id,
      state: 'Closed',
      reportedAt: '2026-04-05T00:00:00Z',
    });
  }
  // Serve readable open lists so that no walk is left unfinished to resume.
  pages[`${base}?state=triage`] = listHtml({ state: 'triage', ids: [], counts: {} });
  pages[`${base}?state=draft`] = listHtml({ state: 'draft', ids: [], counts: {} });
  pages[detailUrl(TRIAGE_ID)] = detailHtml({
    ghsaId: TRIAGE_ID,
    state: 'Triage',
    reportedAt: '2026-03-01T00:00:00Z',
  });
  // The open advisory the visible triage page names is read between the open
  // and the completed lists when the open table asks for it.
  const lists = [
    `${base}?state=triage`,
    `${base}?state=draft`,
    detailUrl(TRIAGE_ID),
    `${base}?state=published`,
    `${base}?state=closed`,
  ];

  await cache.clear();

  // The page load starts on the open table, whose walk reads the open
  // advisory, and the maintainer then opens this view.
  const first = await page();
  const before = asked.length;
  await table.refresh(first);
  doneToggle(first).click();
  await view.collect(first);
  assert.deepStrictEqual(
    asked.slice(before),
    [...lists, ...published.map(detailUrl), ...closed.map(detailUrl)],
    'the first visit walks every list and reads every advisory they name'
  );
  // The view's walk goes on past its reads; let it end before the view opens again.
  const parsed = table.pageOf(first);
  assert.ok(parsed !== null, 'the page reads as a list');
  await table.walk(first, parsed);

  clockAt += 60 * MINUTE;
  pages[`${base}?state=published`] = listHtml({
    state: 'published',
    ids: [added, ...published],
    counts: { published: 3, closed: 1 },
  });
  const again = asked.length;
  doneToggle(first).click();
  doneToggle(first).click();
  await view.collect(first);
  await table.walk(first, parsed);
  // The open advisory has gone stale, and only the open table reads it.
  assert.deepStrictEqual(
    asked.slice(again),
    [],
    'a second visit in the same page load walked a list or read an advisory'
  );

  const second = await page();
  const at = asked.length;
  const held = await view.collect(second);
  assert.deepStrictEqual(
    asked.slice(at),
    [...lists.filter((url) => url !== detailUrl(TRIAGE_ID)), detailUrl(added)],
    'the next page load did not walk the lists again, or reread an advisory still fresh'
  );
  assert.strictEqual(held?.members.length, 4, 'and it drew the whole corpus');
  assert.deepStrictEqual(held?.unread, [], 'every row backed by a read');
  delete pages[`${base}?state=triage`];
  delete pages[`${base}?state=draft`];
  delete pages[detailUrl(TRIAGE_ID)];
});

test("a corpus is not drawn under the repository the maintainer moved to", async () => {
  const other = { owner: 'git-utensils', repo: 'Fork-Knife' };
  const doc = await page(await cachedCorpus([{ ghsaId: ghsa('nnnn'), state: 'closed' }]));
  assert.strictEqual(
    doc.querySelectorAll(`#${view.ROOT_ID} li.bghsa-done-row`).length,
    1,
    'the corpus is drawn on the repository it was collected on'
  );
  assert.strictEqual(table.refOf(doc)?.repo, REF.repo, 'which is the one the page names');

  one(doc, '#repo-content-turbo-frame').innerHTML = listHtml({
    state: 'published',
    ids: [ghsa('oooo')],
  }).replaceAll(`/${REF.owner}/${REF.repo}/`, `/${other.owner}/${other.repo}/`);
  const root = await table.render(doc);
  if (root === null) throw new Error('the page offered no anchor');
  assert.strictEqual(table.refOf(doc)?.repo, other.repo, 'the page names the repository moved to');

  assert.strictEqual(
    doc.querySelectorAll(`#${view.ROOT_ID} li.bghsa-done-row`).length,
    0,
    "the previous repository's rows are drawn under the new page"
  );
  assert.strictEqual(
    textOf(doc, `#${view.ROOT_ID} .bghsa-done-count`),
    '0 advisories',
    'and its count with them'
  );
  assert.strictEqual(view.stateOf(doc).corpus, null, 'the view is still holding them');
});

test('a page or a read the crawl could not take shows a banner', async () => {
  const base = `/${REF.owner}/${REF.repo}/security/advisories`;
  const closedUrl = `${base}?state=closed`;
  const readable = ghsa('pppp');
  const unreadable = ghsa('qqqq');
  const alsoUnreadable = ghsa('rrrr');
  pages[`${base}?state=published`] = listHtml({
    state: 'published',
    ids: [readable, unreadable, alsoUnreadable],
    counts: { published: 3, closed: 0 },
  });
  pages[detailUrl(readable)] = detailHtml({
    ghsaId: readable,
    state: 'Published',
    reportedAt: '2026-03-02T00:00:00Z',
  });
  delete pages[closedUrl];
  delete pages[detailUrl(unreadable)];
  delete pages[detailUrl(alsoUnreadable)];
  await cache.clear();

  const doc = await page();
  const held = await view.collect(doc);
  assert.ok(held !== null, 'the collection ran');

  const banner = one(doc, `#${view.ROOT_ID} .bghsa-done-banner`);
  const lines = textsOf(banner, '.bghsa-done-failure');
  assert.strictEqual(lines.length, 3, `the failures named: ${lines.join(' | ')}`);
  assert.strictEqual(
    banner.textContent ?? '',
    lines.join(''),
    'the banner is the failure lines and nothing above them'
  );
  assert.ok(
    lines.includes(`Failed to load ${closedUrl}`),
    `the list page that failed is named: ${lines.join(' | ')}`
  );
  assert.ok(
    lines.includes(`Failed to load ${unreadable}`) &&
      lines.includes(`Failed to load ${alsoUnreadable}`),
    `each advisory whose read failed is named: ${lines.join(' | ')}`
  );
  assert.deepStrictEqual(view.stateOf(doc).failures, lines, 'the view holds what it drew');
});

test('a second collection names the reads that failed in it', async () => {
  const base = `/${REF.owner}/${REF.repo}/security/advisories`;
  const readable = ghsa('ssss');
  const unreadable = ghsa('tttt');
  for (const state of ['published', 'closed']) {
    pages[`${base}?state=${state}`] = listHtml({
      state,
      ids: state === 'published' ? [readable, unreadable] : [],
      counts: { published: 2, closed: 0 },
    });
  }
  pages[detailUrl(readable)] = detailHtml({
    ghsaId: readable,
    state: 'Published',
    reportedAt: '2026-03-02T00:00:00Z',
  });
  delete pages[detailUrl(unreadable)];
  await cache.clear();

  const doc = await page();
  assert.ok((await view.collect(doc)) !== null, 'the first collection ran');
  assert.deepStrictEqual(
    view.stateOf(doc).failures,
    [`Failed to load ${unreadable}`],
    'the first collection named the read that failed'
  );

  pages[detailUrl(unreadable)] = detailHtml({
    ghsaId: unreadable,
    state: 'Published',
    reportedAt: '2026-03-03T00:00:00Z',
  });
  assert.ok((await view.collect(doc)) !== null, 'the second collection ran');
  assert.deepStrictEqual(view.stateOf(doc).failures, [], 'the second collection named a failure');
  assert.strictEqual(
    doc.querySelector(`#${view.ROOT_ID} .bghsa-done-banner`),
    null,
    'a collection that read everything drew a banner'
  );
});

test('a collection that resumes names only what it could not read', async () => {
  const failing = ghsa('zdzd');
  const other = ghsa('zeze');
  pages[listUrl(REF, 'published')] = listHtml({
    state: 'published',
    ids: [failing, other],
    counts: { published: 2, closed: 0 },
  });
  pages[listUrl(REF, 'closed')] = listHtml({
    state: 'closed',
    ids: [],
    counts: { published: 2, closed: 0 },
  });
  pages[detailUrl(other)] = detailHtml({
    ghsaId: other,
    state: 'Published',
    reportedAt: '2026-03-02T00:00:00Z',
  });
  delete pages[detailUrl(failing)];
  await cache.clear();

  const doc = await page();
  during[detailUrl(failing)] = async () => {
    await moveTo(doc, MOVED, [ghsa('zaaa')]);
    table.ensureRefresh(doc, QUEUE_OPTIONS);
  };
  await view.collect(doc, QUEUE_OPTIONS);
  const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
  assert.deepStrictEqual(
    queue.progress().failed,
    [failing],
    'the stopped pass kept no record of the read that failed'
  );

  pages[detailUrl(failing)] = detailHtml({
    ghsaId: failing,
    state: 'Published',
    reportedAt: '2026-03-03T00:00:00Z',
  });
  await moveTo(doc, REF, [failing, other]);
  assert.ok((await view.collect(doc, QUEUE_OPTIONS)) !== null, 'the collection ran');

  assert.deepStrictEqual(
    view.stateOf(doc).failures,
    [],
    'an advisory the collection read is named as one it could not'
  );
  assert.strictEqual(
    doc.querySelector(`#${view.ROOT_ID} .bghsa-done-banner`),
    null,
    'a collection that read everything drew a banner'
  );
  assert.deepStrictEqual(
    view.stateOf(doc).corpus?.unread,
    [],
    'the advisory the banner would name is drawn unread'
  );
});

const MOVED = { owner: 'git-utensils', repo: 'Fork-Knife' };

/**
 * Replace the frame for a soft navigation to another repository.
 *
 * @param {Document} doc
 * @param {{ owner: string, repo: string }} ref
 * @param {readonly string[]} ids What the list page there names.
 * @returns {Promise<void>}
 */
async function moveTo(doc, ref, ids) {
  one(doc, '#repo-content-turbo-frame').innerHTML = listHtml({
    state: 'published',
    ids: [...ids],
    counts: { published: ids.length, closed: 0 },
  }).replaceAll(`/${REF.owner}/${REF.repo}/`, `/${ref.owner}/${ref.repo}/`);
  if ((await table.render(doc)) === null) throw new Error('the page offered no anchor');
}

/**
 * @param {{ owner: string, repo: string }} ref
 * @param {string} state
 * @returns {string} the path that state's first list page is read from.
 */
function listUrl(ref, state) {
  return `/${ref.owner}/${ref.repo}/security/advisories?state=${state}`;
}

test('a collection that ends does not report the one now running finished', async () => {
  const left = ghsa('rrrr');
  const moved = ghsa('ssss');
  pages[listUrl(REF, 'published')] = listHtml({
    state: 'published',
    ids: [left],
    counts: { published: 1, closed: 0 },
  });
  pages[listUrl(REF, 'closed')] = listHtml({
    state: 'closed',
    ids: [],
    counts: { published: 1, closed: 0 },
  });
  pages[detailUrl(left)] = detailHtml({
    ghsaId: left,
    state: 'Published',
    reportedAt: '2026-03-02T00:00:00Z',
  });
  await cache.clear();

  /** @type {() => void} */
  let release = () => {};
  const held = new Promise((resolve) => {
    release = () => {
      resolve(undefined);
    };
  });
  pages[listUrl(MOVED, 'published')] = listHtml({
    state: 'published',
    ids: [moved],
    counts: { published: 1, closed: 0 },
  }).replaceAll(`/${REF.owner}/${REF.repo}/`, `/${MOVED.owner}/${MOVED.repo}/`);
  during[listUrl(MOVED, 'published')] = () => held;

  const doc = await page();
  /** @type {Promise<unknown> | null} */
  let arriving = null;
  during[detailUrl(left)] = async () => {
    await moveTo(doc, MOVED, [moved]);
    arriving = view.collect(doc, QUEUE_OPTIONS);
  };

  await view.collect(doc, QUEUE_OPTIONS);
  assert.ok(arriving !== null, 'the collection of the repository moved to never started');

  assert.strictEqual(
    view.stateOf(doc).reading,
    true,
    'the collection that ended reported the one still crawling finished'
  );
  const drawn = (one(doc, `#${view.ROOT_ID}`).textContent ?? '').replace(/\s+/g, ' ');
  assert.ok(drawn.includes(view.LOADING_TEXT), `the view drew: ${drawn}`);
  assert.ok(!drawn.includes(view.EMPTY_TEXT), `the view drew: ${drawn}`);

  release();
  await arriving;
});

test('a collection spends no request on a repository the page has left', async () => {
  const published = [ghsa('tttt'), ghsa('uuuu'), ghsa('vvvv')];
  pages[listUrl(REF, 'published')] = listHtml({
    state: 'published',
    ids: published,
    counts: { published: published.length, closed: 1 },
  });
  pages[listUrl(REF, 'closed')] = listHtml({
    state: 'closed',
    ids: [ghsa('wwww')],
    counts: { published: published.length, closed: 1 },
  });
  for (const id of [...published, ghsa('wwww')]) {
    pages[detailUrl(id)] = detailHtml({
      ghsaId: id,
      state: 'Published',
      reportedAt: '2026-03-02T00:00:00Z',
    });
  }
  await cache.clear();

  const doc = await page();
  const mine = `/${REF.owner}/${REF.repo}/`;
  during[listUrl(REF, 'published')] = async () => {
    await moveTo(doc, MOVED, [ghsa('xxxx')]);
    table.ensureRefresh(doc, QUEUE_OPTIONS);
  };

  const before = asked.length;
  await view.collect(doc, QUEUE_OPTIONS);

  assert.deepStrictEqual(
    asked.slice(before).filter((url) => url.startsWith(mine)),
    [listUrl(REF, 'triage'), listUrl(REF, 'draft'), listUrl(REF, 'published')],
    'the collection carried on reading a repository nobody was looking at'
  );
  assert.strictEqual(
    view.stateOf(doc).reading,
    false,
    'the view reports a collection running that it put down'
  );

  // The stop came before the published advisories were queued. Coming back
  // walks the lists again and reads them then.
  const back = asked.length;
  await view.collect(await page(), QUEUE_OPTIONS);
  assert.deepStrictEqual(
    asked
      .slice(back)
      .filter((url) => url.startsWith(mine) && !url.includes('?state='))
      .sort(),
    [...published, ghsa('wwww')].map(detailUrl).sort(),
    'coming back left an advisory the stopped collection had found unread'
  );
});

test('a read that names no advisory offers no write from here', async () => {
  const read = parseDetail.parseDetail(document(fixture('triage-thread.html')));
  assert.ok(read !== null && read.ref !== null, 'the fixture reads as an advisory');
  // An advisory can be cached with a null reference.
  // Writing requires the repository and advisory identifier.
  const held = await cachedCorpus([
    { ghsaId: TRIAGE_ID, state: 'closed', record: { ...read, ref: null } },
  ]);
  const built = view.memberOf(held, TRIAGE_ID)?.advisory ?? null;
  assert.ok(built !== null, 'the cached entry read back as an advisory');
  assert.strictEqual(built.ref, null, 'and it names no advisory to write on');

  const rows = view.rowsOf(held);
  assert.strictEqual(rows.length, 1, 'the member is a row');
  assert.strictEqual(rows[0]?.read, true, 'a read backs it');
  assert.strictEqual(rows[0]?.writable, false, 'and no write can be aimed at it');

  const doc = await page(held);
  assert.ok(
    one(doneRow(doc, TRIAGE_ID), 'button.bghsa-done-save').hasAttribute('disabled'),
    'the control offers a write that would have nowhere to go'
  );
});

/**
 * Wait for work no caller awaits, such as work a click starts.
 *
 * @param {string} what What the page never did, for the failure message.
 * @param {() => boolean} done
 * @returns {Promise<void>}
 */
async function until(what, done) {
  for (let round = 0; round < 400; round += 1) {
    if (done()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`the page never ${what}`);
}

/**
 * Long enough that every advisory read before it is stale. A published one
 * is stale after 30 days and up to 5 more.
 */
const ALL_STALE = 36 * 24 * 60 * MINUTE;

/**
 * Serve the visible triage list with its one open advisory, and completed
 * lists holding one published and one closed advisory, every page readable.
 * Start a page load on the open table the way the content script does, with
 * one render pass whose refresh walks the lists and reads the open advisory,
 * then the completed ones, and return once that refresh and its walk have
 * ended. The location stays on the repository's list until `leave` runs.
 *
 * @param {string} prefix Two letters that make the completed advisories' IDs.
 * @returns {Promise<{
 *   doc: Document,
 *   published: string,
 *   closed: string,
 *   walked: string[],
 *   leave: () => void,
 * }>}
 */
async function walkedOnTable(prefix) {
  const published = ghsa(`${prefix}pp`);
  const closed = ghsa(`${prefix}cc`);
  const counts = { triage: 1, published: 1, closed: 1 };
  pages[listUrl(REF, 'triage')] = listHtml({ state: 'triage', ids: [TRIAGE_ID], counts });
  pages[listUrl(REF, 'draft')] = listHtml({ state: 'draft', ids: [], counts });
  pages[listUrl(REF, 'published')] = listHtml({ state: 'published', ids: [published], counts });
  pages[listUrl(REF, 'closed')] = listHtml({ state: 'closed', ids: [closed], counts });
  /** @type {[string, string][]} */
  const read = [
    [TRIAGE_ID, 'Triage'],
    [published, 'Published'],
    [closed, 'Closed'],
  ];
  for (const [id, state] of read) {
    pages[detailUrl(id)] = detailHtml({ ghsaId: id, state, reportedAt: '2026-03-02T00:00:00Z' });
  }
  await cache.clear();
  const location = globalThis.location;
  globalThis.location = /** @type {Location} */ (
    /** @type {unknown} */ ({ pathname: `/${REF.owner}/${REF.repo}/security/advisories` })
  );
  const leave = () => {
    globalThis.location = location;
    for (const [id] of read) delete pages[detailUrl(id)];
  };
  try {
    const doc = await page();
    const before = asked.length;
    await table.passFor(doc, QUEUE_OPTIONS)();
    assert.ok(table.progressOf(doc) !== null, 'the render pass started no refresh');
    await table.refresh(doc, QUEUE_OPTIONS);
    return { doc, published, closed, walked: asked.slice(before), leave };
  } catch (error) {
    leave();
    throw error;
  }
}

test('the statistics shown after the walk ended read the stale advisories at once', async () => {
  const { doc, published, closed, walked, leave } = await walkedOnTable('sa');
  try {
    assert.deepStrictEqual(walked, [
      listUrl(REF, 'triage'),
      listUrl(REF, 'draft'),
      detailUrl(TRIAGE_ID),
      listUrl(REF, 'published'),
      listUrl(REF, 'closed'),
      detailUrl(closed),
      detailUrl(published),
    ]);
    const over = () =>
      textsOf(doc, `#${statistics.ROOT_ID} .bghsa-stats-over span.Label`);
    /** @type {string[]} */
    let reading = [];
    during[detailUrl(published)] = async () => {
      await statistics.load(doc);
      reading = over();
    };

    // Every advisory goes stale. Nothing on the page changes after the
    // click. No render pass runs.
    clockAt += ALL_STALE;
    const before = asked.length;
    statsToggle(doc).click();
    await until(
      'read the stale advisories and drew them',
      () => asked.length - before === 3 && !over().includes('Loading...')
    );
    assert.deepStrictEqual(
      asked.slice(before).sort(),
      [TRIAGE_ID, published, closed].map(detailUrl).sort(),
      'showing the statistics walked a finished list'
    );
    assert.ok(
      reading.includes('Loading...'),
      `the chips while the completed advisories were read: ${JSON.stringify(reading)}`
    );
  } finally {
    delete during[detailUrl(published)];
    leave();
  }
});

test('leaving the statistics shown after the walk ended asks for nothing', async () => {
  const { doc, leave } = await walkedOnTable('sd');
  try {
    const over = () =>
      textsOf(doc, `#${statistics.ROOT_ID} .bghsa-stats-over span.Label`);
    const shown = asked.length;
    statsToggle(doc).click();
    assert.ok(table.progressOf(doc) !== null, 'showing the statistics started no refresh');
    await until(
      'ended the refresh and drew the statistics',
      () => table.progressOf(doc) === null && over().length > 0 && !over().includes('Loading...')
    );
    assert.deepStrictEqual(
      asked.slice(shown),
      [],
      'showing the statistics walked a finished list or read a fresh advisory'
    );

    // Every advisory goes stale. A refresh on leaving would read.
    clockAt += ALL_STALE;
    const before = asked.length;
    statsToggle(doc).click();
    assert.strictEqual(table.viewMode(doc), table.VIEW_TABLE, 'the toggle did not show the table');
    await settled();
    assert.deepStrictEqual(asked.slice(before), [], 'leaving the statistics asked for something');
  } finally {
    leave();
  }
});

test('the completed view shown after the walk ended reads its stale advisories at once', async () => {
  const { doc, published, closed, leave } = await walkedOnTable('sb');
  try {
    // Every advisory goes stale. The refresh that is due reads the open one
    // once the view's reads have ended.
    clockAt += ALL_STALE;
    const before = asked.length;
    doneToggle(doc).click();
    assert.strictEqual(view.stateOf(doc).reading, true, 'the view does not say it is loading');
    await until(
      'read the completed advisories and ended the refresh',
      () =>
        !view.stateOf(doc).reading &&
        asked.length - before === 3 &&
        table.progressOf(doc) === null
    );
    assert.deepStrictEqual(
      asked.slice(before),
      [detailUrl(closed), detailUrl(published), detailUrl(TRIAGE_ID)],
      'opening the view walked a finished list or read an open advisory first'
    );
    assert.deepStrictEqual(view.stateOf(doc).corpus?.unread, [], 'a completed row went unread');
  } finally {
    leave();
  }
});

test('the completed view shown while the statistics read paints each read as it lands', async () => {
  const { doc, published, closed, leave } = await walkedOnTable('se');
  try {
    // Every advisory goes stale. The statistics start a walk whose lists
    // this page load has walked, and the completed view joins it while it
    // reads the completed advisories again.
    clockAt += ALL_STALE;
    const stale = clockAt;
    /** @type {string[]} */
    const said = [];
    during[detailUrl(closed)] = async () => {
      doneToggle(doc).click();
    };
    during[detailUrl(published)] = async () => {
      const held = view.stateOf(doc).corpus;
      const read =
        held === null
          ? 0
          : held.members.filter((each) => each.observedAt !== null && each.observedAt >= stale)
              .length;
      const rows = doc.querySelectorAll(`#${view.ROOT_ID} [data-bghsa-ghsa]`).length;
      said.push(`${rows} rows, ${read} read again`);
    };
    statsToggle(doc).click();
    await until(
      'ended the collection and the walk',
      () => table.viewMode(doc) === view.MODE && !view.stateOf(doc).reading
    );
    assert.deepStrictEqual(said, ['2 rows, 1 read again'], 'the rows waited for the last read');
    assert.deepStrictEqual(view.stateOf(doc).corpus?.unread, [], 'a completed row went unread');
  } finally {
    delete during[detailUrl(published)];
    delete during[detailUrl(closed)];
    leave();
  }
});

test('the open chip counts down past advisories another page has read', async () => {
  const open = [ghsa('ubba'), ghsa('ubbb'), ghsa('ubbc')];
  const [first, second, last] = open;
  const counts = { triage: 4 };
  pages[listUrl(REF, 'triage')] = listHtml({ state: 'triage', ids: open, counts });
  pages[listUrl(REF, 'draft')] = listHtml({ state: 'draft', ids: [], counts });
  pages[listUrl(REF, 'published')] = listHtml({ state: 'published', ids: [], counts });
  pages[listUrl(REF, 'closed')] = listHtml({ state: 'closed', ids: [], counts });
  for (const id of [TRIAGE_ID, ...open]) {
    pages[detailUrl(id)] = detailHtml({ ghsaId: id, state: 'Triage', reportedAt: '2026-03-02T00:00:00Z' });
  }
  await cache.clear();
  clockAt += 31 * 24 * 60 * MINUTE;
  const location = globalThis.location;
  globalThis.location = /** @type {Location} */ (
    /** @type {unknown} */ ({ pathname: `/${REF.owner}/${REF.repo}/security/advisories` })
  );
  try {
    const doc = await page();
    /** @type {string[]} */
    const said = [];
    // Another page reads two of the open advisories while this one reads the
    // visible page's advisory. The walk passes them without a request.
    during[detailUrl(TRIAGE_ID)] = async () => {
      for (const id of [first, second]) {
        const html = detailHtml({ ghsaId: id ?? '', state: 'Triage', reportedAt: '2026-03-02T00:00:00Z' });
        const record = parseDetail.parseDetail(document(html));
        await cache.putAdvisory({ ...REF, ghsaId: id }, record, { storage: cache.storageOf(), at: clockAt });
      }
    };
    during[detailUrl(last ?? '')] = async () => {
      said.push(textsOf(doc, `#${table.ROOT_ID} .bghsa-list-status .bghsa-list-progress`).join('+'));
    };
    const before = asked.length;
    await table.passFor(doc, QUEUE_OPTIONS)();
    await until('ended its refresh', () => table.progressOf(doc) === null);
    assert.deepStrictEqual(
      asked.slice(before).filter((url) => !url.includes('?state=')),
      [detailUrl(TRIAGE_ID), detailUrl(last ?? '')],
      'the walk read an advisory another page had read'
    );
    assert.deepStrictEqual(said, ['Loading open (1 left)...'], 'the chip held still past the advisories passed');
  } finally {
    globalThis.location = location;
    delete during[detailUrl(TRIAGE_ID)];
    delete during[detailUrl(last ?? '')];
    for (const id of [TRIAGE_ID, ...open]) delete pages[detailUrl(id)];
  }
});

test('the completed list says it is loading while the walk goes on past a failed list page', async () => {
  const closed = ghsa('uccc');
  const failing = pages[listUrl(REF, 'published')];
  delete pages[listUrl(REF, 'published')];
  pages[listUrl(REF, 'closed')] = listHtml({ state: 'closed', ids: [closed], counts: { closed: 1 } });
  pages[detailUrl(closed)] = detailHtml({ ghsaId: closed, state: 'Closed', reportedAt: '2026-03-02T00:00:00Z' });
  await cache.clear();
  try {
    const doc = await page();
    const body = () => textsOf(doc, `#${view.ROOT_ID} .bghsa-done-empty`).join('+') || 'rows';
    const failures = () => textsOf(doc, `#${view.ROOT_ID} .bghsa-done-failure`).length;
    /** @type {string[]} */
    const said = [];
    during[listUrl(REF, 'closed')] = async () => {
      said.push(`closed list: ${body()} beside ${failures()} failure`);
    };
    await view.collect(doc, QUEUE_OPTIONS);
    said.push(`the end: ${body()} beside ${failures()} failure`);
    assert.deepStrictEqual(said, [
      'closed list: Loading... beside 1 failure',
      'the end: rows beside 1 failure',
    ]);
  } finally {
    if (failing !== undefined) pages[listUrl(REF, 'published')] = failing;
    delete during[listUrl(REF, 'closed')];
    delete pages[detailUrl(closed)];
  }
});

test('a refresh while the completed view shows reads nothing for it', async () => {
  const { doc, leave } = await walkedOnTable('sc');
  try {
    doneToggle(doc).click();
    await until('read the completed advisories', () => !view.stateOf(doc).reading);
    assert.deepStrictEqual(view.stateOf(doc).corpus?.unread, [], 'a completed row went unread');

    // Every advisory goes stale, and a change on the page starts the
    // refresh while the completed view shows and collects nothing.
    clockAt += 31 * 24 * 60 * MINUTE;
    const before = asked.length;
    await table.passFor(doc, QUEUE_OPTIONS)();
    await table.refresh(doc, QUEUE_OPTIONS);
    assert.deepStrictEqual(
      asked.slice(before),
      [detailUrl(TRIAGE_ID)],
      'the refresh read for a view that was not listening'
    );
  } finally {
    leave();
  }
});

/**
 * Press a toggle while the queue saves the first progress record that holds
 * one advisory pending, and finish that write only after the work the press
 * started has had its turns: the maintainer clicks as the save is under way.
 *
 * @param {string} ghsaId
 * @param {() => void} press
 * @returns {() => void} Takes the hold away if it never met its write.
 */
function pressDuringSave(ghsaId, press) {
  const storage = /** @type {import('../test-support/storage.js').FakeStorage} */ (
    QUEUE_OPTIONS.storage
  );
  const store = storage.set;
  storage.set = async (items) => {
    const saving = Object.entries(items).some(([key, value]) => {
      if (!key.startsWith('queue:') || !schema.isPlainObject(value)) return false;
      const progress = /** @type {Record<string, unknown>} */ (value).record;
      return schema.isPlainObject(progress) && Array.isArray(progress.pending)
        ? progress.pending.includes(ghsaId)
        : false;
    });
    if (saving) {
      storage.set = store;
      press();
      for (let turn = 0; turn < 20; turn += 1) await new Promise(setImmediate);
    }
    return store(items);
  };
  return () => {
    storage.set = store;
  };
}

/**
 * Start a page load on the open table the way the content script does, with
 * every advisory stale: two open advisories on the triage list besides the
 * one the visible page names, two published, and one closed. Each request
 * the page sends notes what the maintainer sees as it goes out: the
 * completed view's status chip, how many of its rows carry a read, and the
 * open table's status chip. Each click presses the completed view's toggle
 * as its request goes out, or, with no request named, once the page load's
 * refresh has ended. Each save presses the toggle while the first write of
 * queue progress holding the advisory it names is being saved. Return once
 * the collection and the walk have ended.
 *
 * @param {string} prefix Two letters that make the advisories' IDs.
 * @param {readonly ((ids: Record<string, string>) => string | null)[]} clicks
 * @param {readonly ((ids: Record<string, string>) => string)[]} [saves]
 * @returns {Promise<{ trace: string[], doc: Document }>}
 */
async function switchedFromTable(prefix, clicks, saves = []) {
  /** @type {Record<string, string>} */
  const ids = {};
  for (const name of ['oa', 'ob', 'pa', 'pb', 'ca']) ids[name] = ghsa(`${prefix}${name}`);
  const open = [ids['oa'] ?? '', ids['ob'] ?? ''];
  const published = [ids['pa'] ?? '', ids['pb'] ?? ''];
  const closed = [ids['ca'] ?? ''];
  const counts = { triage: 3, published: 2, closed: 1 };
  pages[listUrl(REF, 'triage')] = listHtml({ state: 'triage', ids: open, counts });
  pages[listUrl(REF, 'draft')] = listHtml({ state: 'draft', ids: [], counts });
  pages[listUrl(REF, 'published')] = listHtml({ state: 'published', ids: published, counts });
  pages[listUrl(REF, 'closed')] = listHtml({ state: 'closed', ids: closed, counts });
  /** @type {[string, string][]} */
  const read = [
    [TRIAGE_ID, 'Triage'],
    ...open.map((id) => /** @type {[string, string]} */ ([id, 'Triage'])),
    ...published.map((id) => /** @type {[string, string]} */ ([id, 'Published'])),
    ...closed.map((id) => /** @type {[string, string]} */ ([id, 'Closed'])),
  ];
  for (const [id, state] of read) {
    pages[detailUrl(id)] = detailHtml({ ghsaId: id, state, reportedAt: '2026-03-02T00:00:00Z' });
  }
  const names = new Map(Object.entries(ids).map(([name, id]) => [id, name]));
  names.set(TRIAGE_ID, 'triage advisory');
  await cache.clear();
  clockAt += 31 * 24 * 60 * MINUTE;
  const location = globalThis.location;
  globalThis.location = /** @type {Location} */ (
    /** @type {unknown} */ ({ pathname: `/${REF.owner}/${REF.repo}/security/advisories` })
  );
  const urls = [...Object.keys(pages)];
  /** @type {(() => void)[]} */
  const holds = [];
  try {
    const doc = await page();
    /** @type {string[]} */
    const trace = [];
    /** @param {string} what @returns {void} */
    const note = (what) => {
      const done = textsOf(doc, `#${view.ROOT_ID} .bghsa-done-header span.Label`).join('+');
      const held = view.stateOf(doc).corpus;
      const painted = held === null ? 0 : held.members.filter((each) => each.advisory !== null).length;
      const opened = textsOf(doc, `#${table.ROOT_ID} .bghsa-list-status .bghsa-list-progress`);
      trace.push(`${what}: completed ${done || 'none'}, ${painted} read; open ${opened.join('+') || 'none'}`);
    };
    for (const save of saves) {
      holds.push(
        pressDuringSave(save(ids), () => {
          doneToggle(doc).click();
          note('show completed while saving');
        })
      );
    }
    const pressed = new Set(clicks.map((click) => click(ids)));
    for (const url of urls) {
      const what = url.includes('?state=')
        ? `${url.replace(/.*state=/, '')} list`
        : (names.get(url.replace(/.*\//, '')) ?? url);
      during[url] = async () => {
        note(what);
        if (!pressed.has(url)) return;
        doneToggle(doc).click();
        note(`${table.viewMode(doc) === view.MODE ? 'show completed' : 'show open'}`);
      };
    }
    await table.passFor(doc, QUEUE_OPTIONS)();
    await until('ended its refresh', () => table.progressOf(doc) === null);
    if (pressed.has(null)) {
      doneToggle(doc).click();
      note('show completed');
    }
    await until(
      'ended the collection and the walk',
      () => !view.stateOf(doc).reading && table.progressOf(doc) === null
    );
    await settled();
    note('the end');
    return { trace, doc };
  } finally {
    for (const release of holds) release();
    globalThis.location = location;
    for (const url of urls) delete during[url];
    for (const [id] of read) delete pages[detailUrl(id)];
  }
}

test('the completed view shown during the open reads walks and reads its own first', async () => {
  const { trace, doc } = await switchedFromTable('ta', [(ids) => detailUrl(ids['oa'] ?? '')]);
  assert.deepStrictEqual(trace, [
    'triage list: completed none, 0 read; open Loading...',
    'draft list: completed none, 0 read; open Loading...',
    'triage advisory: completed none, 0 read; open Loading open (3 left)...',
    'oa: completed none, 0 read; open Loading open (2 left)...',
    // The open read in flight finishes. The completed lists and advisories
    // go next, and the chip counts them alone.
    'show completed: completed Loading..., 0 read; open Loading open (2 left)...',
    'published list: completed Loading..., 0 read; open Loading open (1 left)...',
    'closed list: completed Loading..., 0 read; open Loading open (1 left)...',
    'ca: completed Loading (3 left)..., 0 read; open Loading open (1 left)...',
    'pa: completed Loading (2 left)..., 1 read; open Loading open (1 left)...',
    'pb: completed Loading (1 left)..., 2 read; open Loading open (1 left)...',
    'ob: completed none, 3 read; open Loading open (1 left)...',
    'the end: completed none, 3 read; open none',
  ]);
  assert.deepStrictEqual(view.stateOf(doc).corpus?.unread, [], 'a completed row went unread');
});

test('the completed view shown after the walk ended asks for nothing the open table read', async () => {
  const { trace, doc } = await switchedFromTable('tc', [() => null]);
  assert.deepStrictEqual(trace, [
    'triage list: completed none, 0 read; open Loading...',
    'draft list: completed none, 0 read; open Loading...',
    'triage advisory: completed none, 0 read; open Loading open (3 left)...',
    'oa: completed none, 0 read; open Loading open (2 left)...',
    'ob: completed none, 0 read; open Loading open (1 left)...',
    'published list: completed none, 0 read; open Loading...',
    'closed list: completed none, 0 read; open Loading...',
    // The open table reads the completed advisories, and its chip counts
    // none of them.
    'ca: completed none, 0 read; open Loading completed (3 left)...',
    'pa: completed none, 0 read; open Loading completed (2 left)...',
    'pb: completed none, 0 read; open Loading completed (1 left)...',
    'show completed: completed Loading..., 0 read; open none',
    'the end: completed none, 3 read; open none',
  ]);
  assert.deepStrictEqual(view.stateOf(doc).corpus?.unread, [], 'a completed row went unread');
});

test('the completed view shown, left, and shown again counts only its own work', async () => {
  const { trace, doc } = await switchedFromTable('td', [
    (ids) => detailUrl(ids['oa'] ?? ''),
    () => listUrl(REF, 'published'),
    (ids) => detailUrl(ids['ob'] ?? ''),
  ]);
  assert.deepStrictEqual(trace, [
    'triage list: completed none, 0 read; open Loading...',
    'draft list: completed none, 0 read; open Loading...',
    'triage advisory: completed none, 0 read; open Loading open (3 left)...',
    'oa: completed none, 0 read; open Loading open (2 left)...',
    'show completed: completed Loading..., 0 read; open Loading open (2 left)...',
    'published list: completed Loading..., 0 read; open Loading open (1 left)...',
    // The open table goes first again while it shows.
    'show open: completed Loading..., 0 read; open Loading open (1 left)...',
    'ob: completed Loading..., 0 read; open Loading open (1 left)...',
    'show completed: completed Loading..., 0 read; open Loading open (1 left)...',
    'closed list: completed Loading..., 0 read; open Loading...',
    'ca: completed Loading (3 left)..., 0 read; open Loading completed (3 left)...',
    'pa: completed Loading (2 left)..., 1 read; open Loading completed (2 left)...',
    'pb: completed Loading (1 left)..., 2 read; open Loading completed (1 left)...',
    'the end: completed none, 3 read; open none',
  ]);
  assert.deepStrictEqual(view.stateOf(doc).corpus?.unread, [], 'a completed row went unread');
});

test('the chip says loading, not a count, while the completed lists are walked', async () => {
  const { published, closed, leave } = await walkedOnTable('tf');
  try {
    // The last page load went away with a published advisory still queued,
    // and every advisory has gone stale since.
    clockAt += ALL_STALE;
    await cache.putProgress(
      REF,
      {
        pending: [published],
        inFlight: null,
        done: [],
        failed: [],
        lastRequestAt: clockAt,
        startedAt: clockAt,
        updatedAt: clockAt,
      },
      { storage: cache.storageOf(), at: clockAt }
    );
    const doc = await page();
    const chip = () => textsOf(doc, `#${view.ROOT_ID} .bghsa-done-header span.Label`).join('+');
    /** @type {string[]} */
    const said = [];
    during[listUrl(REF, 'triage')] = async () => {
      doneToggle(doc).click();
    };
    during[listUrl(REF, 'published')] = async () => {
      said.push(`published list: ${chip()}`);
    };
    during[detailUrl(closed)] = async () => {
      said.push(`first read: ${chip()}`);
    };
    await table.passFor(doc, QUEUE_OPTIONS)();
    await until(
      'ended the collection and the walk',
      () => !view.stateOf(doc).reading && table.progressOf(doc) === null
    );
    // Both rows carry the reads of the page load before this one.
    assert.deepStrictEqual(said, [
      `published list: 2 loaded from cache+${table.WALKING_TEXT}`,
      'first read: 2 loaded from cache+Loading (2 left)...',
    ]);
    assert.deepStrictEqual(view.stateOf(doc).corpus?.unread, [], 'a completed row went unread');
  } finally {
    delete during[listUrl(REF, 'triage')];
    delete during[listUrl(REF, 'published')];
    delete during[detailUrl(closed)];
    leave();
  }
});

test('the completed view shown as the open reads are saved leaves them all to read', async () => {
  const { trace, doc } = await switchedFromTable('tg', [], [(ids) => ids['oa'] ?? '']);
  assert.deepStrictEqual(trace, [
    'triage list: completed none, 0 read; open Loading...',
    'draft list: completed none, 0 read; open Loading...',
    // The completed view loads the saved progress as the open advisories
    // just queued are being saved, and every one of them is still read.
    'show completed while saving: completed Loading..., 0 read; open Loading...',
    'published list: completed Loading..., 0 read; open Loading open (3 left)...',
    'closed list: completed Loading..., 0 read; open Loading open (3 left)...',
    'ca: completed Loading (3 left)..., 0 read; open Loading open (3 left)...',
    'pa: completed Loading (2 left)..., 1 read; open Loading open (3 left)...',
    'pb: completed Loading (1 left)..., 2 read; open Loading open (3 left)...',
    'triage advisory: completed none, 3 read; open Loading open (3 left)...',
    'oa: completed none, 3 read; open Loading open (2 left)...',
    'ob: completed none, 3 read; open Loading open (1 left)...',
    'the end: completed none, 3 read; open none',
  ]);
  assert.deepStrictEqual(view.stateOf(doc).corpus?.unread, [], 'a completed row went unread');
});

/**
 * After a page load on the open table has read everything and every advisory
 * has gone stale, press one view's toggle, which asks the walk for the
 * completed advisories, and press the other's while the queue saves them.
 * Each note says what the completed view's status chip reads, as the second
 * toggle is pressed, as each completed advisory's request goes out, and once
 * the collection and the walk have ended.
 *
 * @param {string} prefix Two letters that make the completed advisories' IDs.
 * @param {(doc: Document) => HTMLElement} first
 * @param {(doc: Document) => HTMLElement} second
 * @returns {Promise<{ said: string[], read: string[], unread: string[] | undefined }>}
 *   What the chip read, the advisories requested, and the completed rows unread.
 */
async function pressedWhileSaving(prefix, first, second) {
  const { doc, published, closed, leave } = await walkedOnTable(prefix);
  /** @type {() => void} */
  let release = () => {};
  try {
    clockAt += ALL_STALE;
    const chip = () => textsOf(doc, `#${view.ROOT_ID} .bghsa-done-header span.Label`).join('+');
    /** @type {string[]} */
    const said = [];
    release = pressDuringSave(published, () => {
      second(doc).click();
      said.push(`pressed while saving: ${chip() || 'none'}`);
    });
    for (const id of [published, closed]) {
      during[detailUrl(id)] = async () => {
        said.push(`${id === published ? 'published' : 'closed'}: ${chip() || 'none'}`);
      };
    }
    const before = asked.length;
    first(doc).click();
    await until('began the collection', () => view.stateOf(doc).reading);
    await until(
      'ended the collection and the walk',
      () => !view.stateOf(doc).reading && table.progressOf(doc) === null
    );
    await settled();
    said.push(`the end: ${chip() || 'none'}`);
    const names = new Map([
      [detailUrl(TRIAGE_ID), 'triage'],
      [detailUrl(published), 'published'],
      [detailUrl(closed), 'closed'],
    ]);
    const read = asked.slice(before).map((url) => names.get(url) ?? url);
    return { said, read: read.sort(), unread: view.stateOf(doc).corpus?.unread };
  } finally {
    release();
    delete during[detailUrl(published)];
    delete during[detailUrl(closed)];
    leave();
  }
}

test('the completed view shown as the statistics reads are saved reads its rows', async () => {
  const { said, read, unread } = await pressedWhileSaving('th', statsToggle, doneToggle);
  assert.deepStrictEqual(read, ['closed', 'published', 'triage'], 'a stale advisory went unread');
  assert.deepStrictEqual(said, [
    'pressed while saving: Loading (2 left)...',
    'closed: Loading (2 left)...',
    'published: Loading (1 left)...',
    'the end: none',
  ]);
  assert.deepStrictEqual(unread, [], 'a completed row went unread');
});

test('the statistics shown as the completed reads are saved leave them to read', async () => {
  const { said, read, unread } = await pressedWhileSaving('ti', doneToggle, statsToggle);
  assert.deepStrictEqual(read, ['closed', 'published', 'triage'], 'a stale advisory went unread');
  assert.deepStrictEqual(said, [
    'pressed while saving: Loading (2 left)...',
    'closed: Loading (2 left)...',
    'published: Loading (1 left)...',
    'the end: none',
  ]);
  assert.deepStrictEqual(unread, [], 'a completed row went unread');
});

/**
 * @param {Document} doc
 * @returns {HTMLElement} the control that reloads the cached advisories.
 */
function reloadButton(doc) {
  return /** @type {HTMLElement} */ (
    /** @type {unknown} */ (one(doc, `#${table.ROOT_ID} .bghsa-done-controls .bghsa-done-reload`))
  );
}

/**
 * @param {Document} doc
 * @returns {string[]} the texts of the chip counting rows loaded from cache,
 *   in the completed view's status line.
 */
function cachedChips(doc) {
  return textsOf(doc, `#${view.ROOT_ID} .bghsa-done-header .bghsa-done-cached`);
}

/**
 * Read two published and one closed advisory in one page load, then start a
 * second page load ten minutes later, on the completed view, whose rows all
 * come from the first one's reads. The advisory pages then name a later
 * report date, which a row shows once its advisory is read again.
 *
 * @param {string} prefix Two letters that make the advisories' IDs.
 * @returns {Promise<{
 *   doc: Document,
 *   parsed: import('../src/common/parse-list.js').ParsedList,
 *   published: string[],
 *   closed: string,
 *   leave: () => void,
 * }>}
 */
async function cachedPage(prefix) {
  const published = [ghsa(`${prefix}pa`), ghsa(`${prefix}pb`)];
  const closed = ghsa(`${prefix}cc`);
  const counts = { published: 2, closed: 1 };
  pages[listUrl(REF, 'triage')] = listHtml({ state: 'triage', ids: [], counts });
  pages[listUrl(REF, 'draft')] = listHtml({ state: 'draft', ids: [], counts });
  pages[listUrl(REF, 'published')] = listHtml({ state: 'published', ids: published, counts });
  pages[listUrl(REF, 'closed')] = listHtml({ state: 'closed', ids: [closed], counts });
  /** @param {string} reportedAt @returns {void} */
  const serve = (reportedAt) => {
    for (const id of published) {
      pages[detailUrl(id)] = detailHtml({ ghsaId: id, state: 'Published', reportedAt });
    }
    pages[detailUrl(closed)] = detailHtml({ ghsaId: closed, state: 'Closed', reportedAt });
  };
  const leave = () => {
    for (const state of ['triage', 'draft', 'published', 'closed']) {
      delete pages[listUrl(REF, state)];
    }
    for (const id of [...published, closed]) delete pages[detailUrl(id)];
  };
  try {
    serve('2026-03-02T00:00:00Z');
    await cache.clear();
    const first = await page();
    const parsed = table.pageOf(first);
    assert.ok(parsed !== null, 'the page reads as a list');
    doneToggle(first).click();
    await view.collect(first, QUEUE_OPTIONS);
    await table.walk(first, parsed);

    clockAt += 10 * MINUTE;
    serve('2026-05-09T00:00:00Z');
    const doc = await page();
    const before = asked.length;
    doneToggle(doc).click();
    await view.collect(doc, QUEUE_OPTIONS);
    await table.walk(doc, parsed);
    assert.deepStrictEqual(
      asked.slice(before).filter((url) => !url.includes('?')),
      [],
      'the second page load read an advisory still fresh'
    );
    return { doc, parsed, published, closed, leave };
  } catch (error) {
    leave();
    throw error;
  }
}

/**
 * @param {Document} doc
 * @param {import('../src/common/parse-list.js').ParsedList} parsed
 * @returns {Promise<void>} Presses the reload control and waits for its reads.
 */
async function reloaded(doc, parsed) {
  reloadButton(doc).click();
  const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
  await until(
    'read the advisories the reload forced',
    () => queue.forcing().length === 0 && !view.stateOf(doc).reading
  );
  await table.walk(doc, parsed);
}

test('the reload rereads the fresh advisories of the rows shown, and only those', async () => {
  const { doc, parsed, closed, leave } = await cachedPage('ra');
  try {
    assert.deepStrictEqual(cachedChips(doc), ['3 loaded from cache']);
    pick(doc, 'state', 'Closed');
    assert.deepStrictEqual(cachedChips(doc), ['1 loaded from cache'], 'the chip ignored the filter');

    const before = asked.length;
    await reloaded(doc, parsed);
    assert.deepStrictEqual(
      asked.slice(before),
      [detailUrl(closed)],
      'the reload read something other than the fresh advisory of the row shown'
    );
    assert.deepStrictEqual(cachedChips(doc), [], 'the chip stands with nothing loaded from cache');

    pick(doc, 'state', '');
    assert.deepStrictEqual(
      cachedChips(doc),
      ['2 loaded from cache'],
      'the chip counted a row read in this page load, or lost one read before it'
    );
  } finally {
    leave();
  }
});

test('a completed reload rereads a row a saved reason took out of the filters', async () => {
  const { doc, parsed, closed, leave } = await cachedPage('rg');
  const held = view.stateOf(doc).corpus;
  const read = held === null ? null : (view.memberOf(held, closed)?.advisory ?? null);
  assert.ok(read !== null, 'the closed advisory was not read');
  const key = edit.keyOf(read);
  try {
    pick(doc, 'reason', 'None');
    const drawn = () =>
      Array.from(
        doc.querySelectorAll(`#${view.ROOT_ID} .bghsa-done-rows [data-bghsa-ghsa]`),
        (item) => item.getAttribute('data-bghsa-ghsa')
      );
    assert.deepStrictEqual(drawn(), [closed]);
    // A save records the reason it wrote, then writes the cache and only
    // then draws the view again. The press lands between the two.
    edit.written.set(
      key,
      globalThis.bghsa.merge.mergeSnapshots(ended(closed, 'closed', 'out of scope').comments)
    );
    assert.deepStrictEqual(drawn(), [closed], 'the row left the view before the press');
    const before = asked.length;
    await reloaded(doc, parsed);
    assert.deepStrictEqual(
      asked.slice(before),
      [detailUrl(closed)],
      'the reload read something other than the row drawn'
    );
  } finally {
    edit.written.delete(key);
    leave();
  }
});

test('the reload counts down, repaints each row as it lands, and reads each once', async () => {
  const { doc, parsed, published, closed, leave } = await cachedPage('rb');
  const ids = [...published, closed];
  try {
    const repainted = () =>
      ids.filter((id) => textOf(doneRow(doc, id), '.bghsa-done-meta').includes('opened 2026-05-09'))
        .length;
    /** @type {string[]} */
    const said = [];
    const record = async () => {
      const chip = textsOf(
        doc,
        `#${view.ROOT_ID} .bghsa-done-header span.Label:not(.bghsa-done-cached)`
      ).join('+');
      said.push(`${chip} | ${cachedChips(doc).join('+') || 'no chip'} | ${repainted()} repainted`);
    };
    let reads = 0;
    for (const id of ids) {
      during[detailUrl(id)] = async () => {
        reads += 1;
        // A second press after the first read landed.
        if (reads === 2) reloadButton(doc).click();
        await record();
      };
    }
    const before = asked.length;
    await reloaded(doc, parsed);
    assert.deepStrictEqual(
      asked.slice(before).sort(),
      ids.map(detailUrl).sort(),
      'the reload skipped an advisory or read one twice'
    );
    assert.deepStrictEqual(said, [
      'Loading (3 left)... | 3 loaded from cache | 0 repainted',
      'Loading (2 left)... | 2 loaded from cache | 1 repainted',
      'Loading (1 left)... | 1 loaded from cache | 2 repainted',
    ]);
    assert.strictEqual(repainted(), 3, 'a row kept the data read before the reload');
    assert.deepStrictEqual(cachedChips(doc), [], 'the chip stands with nothing loaded from cache');
  } finally {
    for (const id of ids) delete during[detailUrl(id)];
    leave();
  }
});

test('the reload control is held while no row shows, and unread rows are not counted', async () => {
  const doc = await page(corpusOf([]));
  try {
    assert.strictEqual(reloadButton(doc).textContent, 'Reload cached advisories');
    assert.ok(reloadButton(doc).hasAttribute('disabled'), 'the control stands ready over no rows');
    assert.deepStrictEqual(cachedChips(doc), []);

    const id = ghsa('rccc');
    view.setState(doc, {
      corpus: corpusOf([
        member({ ghsaId: id, state: 'closed', advisory: ended(id, 'closed', null) }),
        member({ ghsaId: ghsa('rddd'), state: 'closed' }),
      ]),
      ref: REF,
    });
    view.draw(doc);
    assert.ok(!reloadButton(doc).hasAttribute('disabled'), 'the control is held over rows');
    assert.deepStrictEqual(
      cachedChips(doc),
      ['1 loaded from cache'],
      'the chip counted a row never read, or missed one read before the page load'
    );
  } finally {
    view.setState(doc, { corpus: null, ref: null });
  }
});

test('a reload pressed while the collection walks is read by that collection', async () => {
  const { published, closed, leave } = await cachedPage('re');
  try {
    // A third page load, pressed while its walk reads the closed list, with
    // the rows the lists held at the last page load shown.
    clockAt += 10 * MINUTE;
    const doc = await page();
    const parsed = table.pageOf(doc);
    assert.ok(parsed !== null, 'the page reads as a list');
    /** @type {string[]} */
    let shown = [];
    during[listUrl(REF, 'closed')] = async () => {
      shown = Array.from(doc.querySelectorAll(`#${view.ROOT_ID} [data-bghsa-ghsa]`)).map(
        (row) => row.getAttribute('data-bghsa-ghsa') ?? ''
      );
      reloadButton(doc).click();
      await settled();
    };
    const before = asked.length;
    doneToggle(doc).click();
    await view.collect(doc, QUEUE_OPTIONS);
    await table.walk(doc, parsed);
    const ids = [...published, closed].sort();
    assert.deepStrictEqual(shown.sort(), ids, 'the press came with other rows shown');
    assert.deepStrictEqual(
      asked.slice(before).filter((url) => !url.includes('?')).sort(),
      ids.map(detailUrl).sort(),
      'the collection left a forced read unread, or read one twice'
    );
    assert.deepStrictEqual(cachedChips(doc), [], 'a row kept its data from cache');
  } finally {
    delete during[listUrl(REF, 'closed')];
    leave();
  }
});

test('a reload pressed as the collection ends its reads is read by the next one', async () => {
  const { published, closed, leave } = await cachedPage('rf');
  const storage = /** @type {import('../test-support/storage.js').FakeStorage} */ (
    QUEUE_OPTIONS.storage
  );
  const get = storage.get;
  try {
    // A third page load, pressed once the collection's reads have ended. The
    // collection's last look at the cached advisories waits until the press
    // has been taken. The collection has not ended when it lands.
    clockAt += 10 * MINUTE;
    const doc = await page();
    const parsed = table.pageOf(doc);
    assert.ok(parsed !== null, 'the page reads as a list');
    doneToggle(doc).click();
    const collected = view.collect(doc, QUEUE_OPTIONS);
    /** @type {() => void} */
    let release = () => {};
    const held = new Promise((resolve) => {
      release = () => resolve(undefined);
    });
    let before = asked.length;
    let reading = false;
    const pressed = table.walk(doc, parsed, QUEUE_OPTIONS, {}, 'done').then(async () => {
      storage.get = async (keys) => {
        const named = Array.isArray(keys) ? keys : [keys];
        if (named.some((key) => String(key).startsWith(cache.ADVISORY_PREFIX))) await held;
        return get(keys);
      };
      before = asked.length;
      reloadButton(doc).click();
      await settled();
      reading = view.stateOf(doc).reading;
      storage.get = get;
      release();
    });
    await Promise.all([collected, pressed]);
    assert.ok(reading, 'the collection ended before the press was taken');
    const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
    await until(
      'read the advisories the reload forced',
      () => queue.forcing().length === 0 && !view.stateOf(doc).reading
    );
    assert.deepStrictEqual(
      asked.slice(before).filter((url) => !url.includes('?')).sort(),
      [...published, closed].map(detailUrl).sort(),
      'a forced read went unread, or one was read twice'
    );
  } finally {
    storage.get = get;
    leave();
  }
});

test('a reload of a row reopened since the lists were last walked reads it', async () => {
  const { published, closed, leave } = await cachedPage('rg');
  try {
    // GitHub moved the closed advisory back to triage before this page load.
    clockAt += 10 * MINUTE;
    const counts = { triage: 1, published: 2, closed: 0 };
    pages[listUrl(REF, 'triage')] = listHtml({ state: 'triage', ids: [closed], counts });
    pages[listUrl(REF, 'closed')] = listHtml({ state: 'closed', ids: [], counts });
    pages[detailUrl(closed)] = detailHtml({
      ghsaId: closed,
      state: 'Triage',
      reportedAt: '2026-05-09T00:00:00Z',
    });
    const doc = await page();
    const parsed = table.pageOf(doc);
    assert.ok(parsed !== null, 'the page reads as a list');
    /** @type {string[]} */
    let shown = [];
    during[listUrl(REF, 'closed')] = async () => {
      shown = Array.from(doc.querySelectorAll(`#${view.ROOT_ID} [data-bghsa-ghsa]`)).map(
        (row) => row.getAttribute('data-bghsa-ghsa') ?? ''
      );
      reloadButton(doc).click();
      await settled();
    };
    const before = asked.length;
    doneToggle(doc).click();
    await view.collect(doc, QUEUE_OPTIONS);
    const ids = [...published, closed].sort();
    assert.deepStrictEqual(shown.sort(), ids, 'the press came with other rows shown');
    const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
    await until('ended the collection', () => !view.stateOf(doc).reading);
    assert.deepStrictEqual(queue.forcing(), [], 'a forced read outlived the reload');
    assert.deepStrictEqual(queue.progress().pending, [], 'a forced read stayed queued');
    assert.deepStrictEqual(
      asked.slice(before).filter((url) => !url.includes('?')).sort(),
      ids.map(detailUrl).sort(),
      'the reload left the reopened advisory unread, or read one twice'
    );
    await table.walk(doc, parsed);
  } finally {
    delete during[listUrl(REF, 'closed')];
    leave();
  }
});

/**
 * @param {Document} doc
 * @param {string} selector
 * @returns {HTMLElement} the element that selector finds.
 */
function button(doc, selector) {
  return /** @type {HTMLElement} */ (/** @type {unknown} */ (one(doc, selector)));
}

/**
 * @param {Element} node
 * @returns {string[]} the classes it carries, sorted.
 */
function classesOf(node) {
  return (node.getAttribute('class') ?? '').split(/\s+/).filter((name) => name !== '').sort();
}

/**
 * Serve two triage advisories, one draft, one published, and one closed.
 * Read all five in one page load on the open table, then start a second page
 * load two minutes later, on the open table, whose rows all come from the
 * first one's reads. The location stays on the repository's list until
 * `leave` runs.
 *
 * @param {string} prefix Two letters that make the advisories' IDs.
 * @returns {Promise<{
 *   doc: Document,
 *   triage: string[],
 *   draft: string,
 *   done: string[],
 *   leave: () => void,
 * }>}
 */
async function cachedOnTable(prefix) {
  const triage = [TRIAGE_ID, ghsa(`${prefix}tt`)];
  const draft = ghsa(`${prefix}dd`);
  const published = ghsa(`${prefix}pp`);
  const closed = ghsa(`${prefix}cc`);
  const counts = { triage: 2, draft: 1, published: 1, closed: 1 };
  pages[listUrl(REF, 'triage')] = listHtml({ state: 'triage', ids: triage, counts });
  pages[listUrl(REF, 'draft')] = listHtml({ state: 'draft', ids: [draft], counts });
  pages[listUrl(REF, 'published')] = listHtml({ state: 'published', ids: [published], counts });
  pages[listUrl(REF, 'closed')] = listHtml({ state: 'closed', ids: [closed], counts });
  /** @type {[string, string][]} */
  const read = [
    ...triage.map((id) => /** @type {[string, string]} */ ([id, 'Triage'])),
    [draft, 'Draft'],
    [published, 'Published'],
    [closed, 'Closed'],
  ];
  /** @param {string} reportedAt @returns {void} */
  const serve = (reportedAt) => {
    for (const [id, state] of read) {
      pages[detailUrl(id)] = detailHtml({ ghsaId: id, state, reportedAt });
    }
  };
  const location = globalThis.location;
  globalThis.location = /** @type {Location} */ (
    /** @type {unknown} */ ({ pathname: `/${REF.owner}/${REF.repo}/security/advisories` })
  );
  const leave = () => {
    globalThis.location = location;
    for (const [id] of read) delete pages[detailUrl(id)];
  };
  try {
    serve('2026-03-02T00:00:00Z');
    await cache.clear();
    const first = await page();
    const parsed = table.pageOf(first);
    assert.ok(parsed !== null, 'the page reads as a list');
    await table.passFor(first, QUEUE_OPTIONS)();
    await table.refresh(first, QUEUE_OPTIONS);
    await table.walk(first, parsed, QUEUE_OPTIONS, {}, 'done');

    // Open advisories go stale after five minutes.
    clockAt += 2 * MINUTE;
    serve('2026-05-09T00:00:00Z');
    const doc = await page();
    const before = asked.length;
    await table.passFor(doc, QUEUE_OPTIONS)();
    await table.refresh(doc, QUEUE_OPTIONS);
    assert.deepStrictEqual(
      asked.slice(before).filter((url) => !url.includes('?')),
      [],
      'the second page load read an advisory still fresh'
    );
    return { doc, triage, draft, done: [published, closed], leave };
  } catch (error) {
    leave();
    throw error;
  }
}

/**
 * @param {Document} doc
 * @returns {string[]} the texts of the open table's chip counting rows loaded
 *   from cache, in its status line.
 */
function openCachedChips(doc) {
  return textsOf(doc, `#${table.ROOT_ID} .bghsa-list-status .bghsa-list-cached`);
}

/**
 * @param {Document} doc
 * @param {string} facet
 * @param {string} value The selected value, or an empty string for any.
 * @returns {void} Picks the value in the open table's filter.
 */
function pickOpen(doc, facet, value) {
  const control = one(
    doc,
    `#${table.ROOT_ID} .bghsa-list-controls [${table.FACET_ATTRIBUTE}="${facet}"]`
  );
  for (const item of itemNodes(control)) {
    if ((item.getAttribute(table.VALUE_ATTRIBUTE) ?? '') !== value) continue;
    /** @type {HTMLElement} */ (/** @type {unknown} */ (item)).click();
    return;
  }
  throw new Error(`the open ${facet} filter offers no ${value === '' ? 'reset item' : value}`);
}

test('the open table reload sits beside Reset and rereads the open rows shown once', async () => {
  const { doc, triage, leave } = await cachedOnTable('oa');
  try {
    const reload = () => button(doc, `#${table.ROOT_ID} .bghsa-list-controls .bghsa-list-reload`);
    const reset = one(doc, `#${table.ROOT_ID} .bghsa-list-controls .bghsa-list-reset`);
    assert.strictEqual(reload().textContent, 'Reload cached advisories');
    assert.ok(reload().previousElementSibling === reset, 'the control does not follow Reset');
    assert.ok(reset.classList.contains('mr-2'), 'Reset sits flush against the control');
    assert.deepStrictEqual(classesOf(reload()), [
      'bghsa-list-reload',
      'btn',
      'btn-sm',
      'mb-1',
      'mr-2',
    ]);

    assert.deepStrictEqual(openCachedChips(doc), ['3 loaded from cache']);
    const chip = one(doc, `#${table.ROOT_ID} .bghsa-list-cached`);
    assert.ok(
      chip.previousElementSibling?.classList.contains('bghsa-list-count'),
      'the chip does not sit beside the count in the status line'
    );
    pickOpen(doc, 'state', 'Triage');
    assert.deepStrictEqual(
      openCachedChips(doc),
      ['2 loaded from cache'],
      'the chip ignored the filter'
    );

    /** @type {string[]} */
    const said = [];
    let reads = 0;
    for (const id of triage) {
      during[detailUrl(id)] = async () => {
        reads += 1;
        // A second press while the first one's reads go on.
        if (reads === 2) reload().click();
        await settled();
        const progress = textsOf(doc, `#${table.ROOT_ID} .bghsa-list-status .bghsa-list-progress`);
        said.push(`${progress.join('+')} | ${openCachedChips(doc).join('+') || 'no chip'}`);
      };
    }
    const before = asked.length;
    reload().click();
    const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
    await until(
      'read the advisories the reload forced',
      () => queue.forcing().length === 0 && table.progressOf(doc) === null
    );
    assert.deepStrictEqual(
      asked.slice(before).filter((url) => !url.includes('?')).sort(),
      triage.map(detailUrl).sort(),
      'the reload read something other than the open rows shown, or read one twice'
    );
    assert.deepStrictEqual(said, [
      'Loading open (2 left)... | 2 loaded from cache',
      'Loading open (1 left)... | 1 loaded from cache',
    ]);
    assert.deepStrictEqual(
      openCachedChips(doc),
      [],
      'the chip stands with nothing loaded from cache'
    );
    pickOpen(doc, 'state', '');
    assert.deepStrictEqual(
      openCachedChips(doc),
      ['1 loaded from cache'],
      'the chip counted a row read in this page load, or lost the draft read before it'
    );
  } finally {
    for (const id of triage) delete during[detailUrl(id)];
    leave();
  }
});

test('an open table reload pressed after its reads ended is read in that page load', async () => {
  const { triage, draft, leave } = await cachedOnTable('oc');
  const open = [...triage, draft];
  try {
    // A third page load, within five minutes of the reads, pressed while its
    // walk reads the completed lists. The open table reads the open
    // advisories before it walks the completed lists.
    clockAt += MINUTE;
    const doc = await page();
    /** @type {string[] | null} */
    let chips = null;
    during[listUrl(REF, 'published')] = async () => {
      chips = openCachedChips(doc);
      button(doc, `#${table.ROOT_ID} .bghsa-list-controls .bghsa-list-reload`).click();
      await settled();
    };
    const before = asked.length;
    await table.passFor(doc, QUEUE_OPTIONS)();
    await table.refresh(doc, QUEUE_OPTIONS);
    assert.deepStrictEqual(
      chips,
      ['3 loaded from cache'],
      'the press came before the published list, or with other rows shown'
    );
    const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
    await until(
      'read the advisories the reload forced',
      () => queue.forcing().length === 0 && table.progressOf(doc) === null
    );
    assert.deepStrictEqual(
      asked.slice(before).filter((url) => !url.includes('?')).sort(),
      open.map(detailUrl).sort(),
      'the page load left a forced read unread, or read one twice'
    );
    assert.deepStrictEqual(openCachedChips(doc), [], 'a row kept its data from cache');
  } finally {
    delete during[listUrl(REF, 'published')];
    leave();
  }
});

test('the open chip returns beside the count while the loading chip shows', async () => {
  const { doc, triage, draft, leave } = await cachedOnTable('od');
  const open = [...triage, draft];
  try {
    /** @type {string[]} */
    let cleared = [];
    /** @type {string[]} */
    let order = [];
    let reads = 0;
    for (const id of open) {
      during[detailUrl(id)] = async () => {
        reads += 1;
        if (reads < open.length) return;
        await settled();
        // Keep only rows read in this page load, then show every row again,
        // the one in flight still loaded from cache.
        pickOpen(doc, 'state', id === draft ? 'Triage' : 'Draft');
        cleared = openCachedChips(doc);
        pickOpen(doc, 'state', '');
        const status = one(doc, `#${table.ROOT_ID} .bghsa-list-status`);
        order = Array.from(status.children).map((node) => {
          if (node.classList.contains('bghsa-list-count')) return 'count';
          if (node.classList.contains('bghsa-list-cached')) return node.textContent ?? '';
          if (node.classList.contains('bghsa-list-progress')) return node.textContent ?? '';
          return node.outerHTML;
        });
      };
    }
    button(doc, `#${table.ROOT_ID} .bghsa-list-controls .bghsa-list-reload`).click();
    const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
    await until(
      'read the advisories the reload forced',
      () => queue.forcing().length === 0 && table.progressOf(doc) === null
    );
    assert.deepStrictEqual(cleared, [], 'the filter kept a row loaded from cache');
    assert.deepStrictEqual(order, ['count', '1 loaded from cache', 'Loading open (1 left)...']);
  } finally {
    for (const id of open) delete during[detailUrl(id)];
    leave();
  }
});

/**
 * @param {Document} doc
 * @param {string} list The class of the element holding a view's rows.
 * @returns {string[]} the advisories of the rows drawn in it, in order.
 */
function drawnRows(doc, list) {
  return Array.from(
    doc.querySelectorAll(`.${list} [data-bghsa-ghsa]`),
    (item) => item.getAttribute('data-bghsa-ghsa') ?? ''
  );
}

test('an open reload rereads a row a read took out of the filters while it shows', async () => {
  const { doc, triage, draft, leave } = await cachedOnTable('of');
  const open = [...triage, draft];
  try {
    pickOpen(doc, 'state', 'Draft');
    assert.deepStrictEqual(drawnRows(doc, 'bghsa-list-rows'), [draft]);
    // The draft is back in triage when it is next read.
    pages[detailUrl(draft)] = detailHtml({
      ghsaId: draft,
      state: 'Triage',
      reportedAt: '2026-05-09T00:00:00Z',
    });
    const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
    const before = asked.length;
    /**
     * @type {{ drawn: string[], state: string[], held: boolean, forced: string[] } | null}
     */
    let pressed = null;
    for (const id of triage) {
      during[detailUrl(id)] = async () => {
        if (pressed !== null || !asked.slice(before).includes(detailUrl(draft))) return;
        await settled();
        const reload = button(doc, `#${table.ROOT_ID} .bghsa-list-controls .bghsa-list-reload`);
        pressed = {
          drawn: drawnRows(doc, 'bghsa-list-rows'),
          state: textsOf(doc, `#${table.ROOT_ID} .bghsa-list-rows .bghsa-list-state`),
          held: reload.hasAttribute('disabled'),
          forced: [],
        };
        reload.click();
        await settled();
        pressed.forced = queue.forcing();
      };
    }
    // Open advisories go stale after five minutes, and the refresh reads
    // them all again.
    clockAt += 6 * MINUTE;
    await table.refresh(doc, QUEUE_OPTIONS);
    await until(
      'read the advisories the reload forced',
      () => queue.forcing().length === 0 && table.progressOf(doc) === null
    );
    assert.deepStrictEqual(
      pressed,
      { drawn: [draft], state: ['Triage'], held: false, forced: [draft] },
      'the press came with other rows drawn, or queued other than the row drawn'
    );
    assert.strictEqual(
      asked.slice(before).filter((url) => url === detailUrl(draft)).length,
      2,
      'the reload did not read the row drawn again'
    );
  } finally {
    for (const id of open) delete during[detailUrl(id)];
    leave();
  }
});

test('an open reload with the completed view drawn rereads only the open rows', async () => {
  const { doc, triage, draft, done, leave } = await cachedOnTable('og');
  const open = [...triage, draft];
  try {
    const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
    doneToggle(doc).click();
    await until(
      'drew the completed rows',
      () =>
        drawnRows(doc, 'bghsa-done-rows').length === done.length &&
        table.progressOf(doc) === null &&
        queue.forcing().length === 0
    );
    doneToggle(doc).click();
    assert.deepStrictEqual(
      [drawnRows(doc, 'bghsa-list-rows').sort(), drawnRows(doc, 'bghsa-done-rows').sort()],
      [open.sort(), done.sort()],
      'the two views were not both drawn'
    );
    const before = asked.length;
    button(doc, `#${table.ROOT_ID} .bghsa-list-controls .bghsa-list-reload`).click();
    await until(
      'read the advisories the reload forced',
      () => queue.forcing().length === 0 && table.progressOf(doc) === null
    );
    assert.deepStrictEqual(
      asked.slice(before).filter((url) => !url.includes('?')).sort(),
      open.map(detailUrl).sort(),
      'the open reload read other than the open rows drawn'
    );
  } finally {
    leave();
  }
});

test('the open chip counts the rows drawn while a read takes one out of the filters', async () => {
  const { doc, draft, leave } = await cachedOnTable('oj');
  try {
    await settled();
    pickOpen(doc, 'state', 'Draft');
    await settled();
    assert.deepStrictEqual(drawnRows(doc, 'bghsa-list-rows'), [draft]);
    assert.deepStrictEqual(openCachedChips(doc), ['1 loaded from cache']);
    const held = await cache.getAdvisory({ ...REF, ghsaId: draft });
    assert.ok(held !== null, 'the draft was not cached');
    // The draft is back in triage, as read before this page load.
    const read = parseDetail.parseDetail(
      document(detailHtml({ ghsaId: draft, state: 'Triage', reportedAt: '2026-05-09T00:00:00Z' }))
    );
    assert.ok(read !== null, 'the page reads as an advisory');
    assert.ok(
      await table.applyEntry(doc, draft, {
        record: read,
        observedAt: held.observedAt,
        state: 'triage',
      }),
      'the drawn row was not replaced'
    );
    assert.deepStrictEqual(
      [
        drawnRows(doc, 'bghsa-list-rows'),
        textsOf(doc, `#${table.ROOT_ID} .bghsa-list-rows .bghsa-list-state`),
      ],
      [[draft], ['Triage']],
      'the row left the table or kept its old state'
    );
    assert.deepStrictEqual(
      openCachedChips(doc),
      ['1 loaded from cache'],
      'the chip stopped counting a row drawn from cache'
    );
    // Read again in this page load.
    await table.applyEntry(doc, draft, { record: read, observedAt: clockAt, state: 'triage' });
    assert.deepStrictEqual(openCachedChips(doc), [], 'the chip kept a row read in this page load');
  } finally {
    leave();
  }
});

test('the statistics reload sits with the exports and rereads all it covers once', async () => {
  const { doc, triage, draft, done, leave } = await cachedOnTable('ob');
  const ids = [...triage, draft, ...done];
  try {
    const over = () => textsOf(doc, `#${statistics.ROOT_ID} .bghsa-stats-over span.Label`);
    const cached = () =>
      textsOf(doc, `#${statistics.ROOT_ID} .bghsa-stats-over .bghsa-stats-cached`);
    statsToggle(doc).click();
    await until(
      'drew the statistics',
      () => !over().includes('Loading...') && cached().length > 0
    );
    assert.deepStrictEqual(cached(), ['5 loaded from cache']);

    const reload = () =>
      button(doc, `#${statistics.ROOT_ID} .bghsa-stats-exports .bghsa-stats-reload`);
    assert.strictEqual(reload().textContent, 'Reload cached advisories');
    const exporting = one(doc, `#${statistics.ROOT_ID} .bghsa-stats-exports .bghsa-stats-export`);
    assert.deepStrictEqual(
      classesOf(reload()).filter((name) => name !== 'bghsa-stats-reload'),
      classesOf(exporting).filter((name) => name !== 'bghsa-stats-export'),
      'the control is styled unlike the exports beside it'
    );

    /** @type {string[]} */
    const said = [];
    let reads = 0;
    for (const id of ids) {
      during[detailUrl(id)] = async () => {
        reads += 1;
        // A second press while the first one's reads go on.
        if (reads === 2) reload().click();
        await settled();
        said.push(cached().join('+') || 'no chip');
      };
    }
    const before = asked.length;
    reload().click();
    const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
    await until(
      'read the advisories the reload forced',
      () => queue.forcing().length === 0 && table.progressOf(doc) === null
    );
    await statistics.load(doc);
    assert.deepStrictEqual(
      asked.slice(before).filter((url) => !url.includes('?')).sort(),
      ids.map(detailUrl).sort(),
      'the reload left a covered advisory unread, or read one twice'
    );
    assert.deepStrictEqual(said, [
      '5 loaded from cache',
      '4 loaded from cache',
      '3 loaded from cache',
      '2 loaded from cache',
      '1 loaded from cache',
    ]);
    assert.deepStrictEqual(cached(), [], 'the chip stands with nothing loaded from cache');
  } finally {
    for (const id of ids) delete during[detailUrl(id)];
    leave();
  }
});

test('the open table shown during a statistics reload counts down the open reads, then the completed ones', async () => {
  const { doc, triage, draft, done, leave } = await cachedOnTable('oe');
  const ids = [...triage, draft, ...done];
  try {
    statsToggle(doc).click();
    await until('drew the statistics', () =>
      textsOf(doc, `#${statistics.ROOT_ID} .bghsa-stats-over .bghsa-stats-cached`).includes(
        '5 loaded from cache'
      )
    );
    /** @type {string[]} */
    const said = [];
    for (const id of ids) {
      during[detailUrl(id)] = async () => {
        // The table is shown once the first read goes out.
        if (said.length === 0) statsToggle(doc).click();
        await settled();
        const progress = textsOf(doc, `#${table.ROOT_ID} .bghsa-list-status .bghsa-list-progress`);
        said.push(`${done.includes(id) ? 'completed' : 'open'} | ${progress.join('+')}`);
      };
    }
    button(doc, `#${statistics.ROOT_ID} .bghsa-stats-exports .bghsa-stats-reload`).click();
    const { queue } = table.queueFor(REF, QUEUE_OPTIONS);
    await until(
      'read the advisories the reload forced',
      () => queue.forcing().length === 0 && table.progressOf(doc) === null
    );
    assert.deepStrictEqual(said, [
      'open | Loading open (3 left)...',
      'open | Loading open (2 left)...',
      'open | Loading open (1 left)...',
      'completed | Loading completed (2 left)...',
      'completed | Loading completed (1 left)...',
    ]);
  } finally {
    for (const id of ids) delete during[detailUrl(id)];
    leave();
  }
});

test('the completed reload sits beside Reset and its chip in the status line', async () => {
  const id = ghsa('rhhh');
  const doc = await page(
    corpusOf([member({ ghsaId: id, state: 'closed', advisory: ended(id, 'closed', null) })])
  );
  try {
    const reset = one(doc, `#${table.ROOT_ID} .bghsa-done-controls .bghsa-done-reset`);
    assert.ok(
      reloadButton(doc).previousElementSibling === reset,
      'the control does not follow Reset'
    );
    assert.ok(reset.classList.contains('mr-2'), 'Reset sits flush against the control');
    assert.deepStrictEqual(classesOf(reloadButton(doc)), [
      'bghsa-done-reload',
      'btn',
      'btn-sm',
      'mb-1',
      'mr-2',
    ]);
    assert.deepStrictEqual(
      textsOf(doc, `#${table.ROOT_ID} .bghsa-done-controls .bghsa-done-cached`),
      [],
      'the chip sits among the controls'
    );
    const chip = one(doc, `#${view.ROOT_ID} .bghsa-done-header .bghsa-done-cached`);
    assert.strictEqual(chip.textContent, '1 loaded from cache');
    assert.ok(
      chip.previousElementSibling?.classList.contains('bghsa-done-count'),
      'the chip does not sit beside the count in the status line'
    );
  } finally {
    view.setState(doc, { corpus: null, ref: null });
  }
});
