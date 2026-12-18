'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { parseHTML, DOMParser } = require('linkedom');

const parseList = require('../src/common/parse-list.js');
const parseDetail = require('../src/common/parse-detail.js');
const cache = require('../src/common/cache.js');
const schema = require('../src/common/schema.js');
const table = require('../src/list/table.js');
const chips = require('../src/common/chips.js');
const fetchQueue = require('../src/common/fetch.js');

const allowlist = require('../src/common/allowlist.js');
const approvals = require('../src/common/approvals.js');
const tracking = require('../src/detail/tracking.js');

const { fakeStorage } = require('../test-support/storage.js');

test.before(async () => {
  allowlist.setStorage({
    get: async () => ({ [allowlist.STORAGE_KEY]: ['git-utensils/spoon-knife'] }),
    set: async () => {},
  });
  await allowlist.load();
});

const AT = Date.parse('2026-08-26T12:00:00Z');

const OBSERVED = Date.parse('2026-08-26T10:00:00Z');

let clockAt = AT;

cache.setClock(() => clockAt);

globalThis.DOMParser = /** @type {typeof globalThis.DOMParser} */ (
  /** @type {unknown} */ (DOMParser)
);

const MINUTE = 60 * 1000;

const REF = { owner: 'git-utensils', repo: 'Spoon-Knife' };

globalThis.location = /** @type {Location} */ (
  /** @type {unknown} */ ({ pathname: `/${REF.owner}/${REF.repo}/security/advisories` })
);

/**
 * @param {string} name
 * @returns {string} one fixture's markup.
 */
function fixture(name) {
  return fs.readFileSync(path.join(__dirname, '..', 'testdata', name), 'utf8');
}

/**
 * @param {string} name
 * @returns {Document}
 */
function listPage(name) {
  const html = [
    '<!doctype html><html><head></head><body>',
    '<div id="repo-content-turbo-frame">',
    fixture(name),
    '</div></body></html>',
  ].join('');
  return /** @type {Document} */ (/** @type {unknown} */ (parseHTML(html).document));
}

/**
 * @param {string} name
 * @returns {unknown}
 */
function storedAdvisory(name) {
  const html = fixture(name);
  const doc = /** @type {Document} */ (/** @type {unknown} */ (parseHTML(html).document));
  const record = parseDetail.parseDetail(doc);
  if (record === null) throw new Error(`${name} is not an advisory detail page`);
  return JSON.parse(JSON.stringify(record));
}

const TRIAGE_RECORD = storedAdvisory('triage-thread.html');
const DRAFT_RECORD = storedAdvisory('draft.html');

/**
 * @param {string} ghsaId
 * @returns {string} the key that advisory's cache entry is held under.
 */
function keyFor(ghsaId) {
  const key = cache.advisoryKey({ ...REF, ghsaId });
  if (key === null) throw new Error(`no cache key for ${ghsaId}`);
  return key;
}

/**
 * @param {unknown} record
 * @param {string} state
 * @returns {import('../src/common/cache.js').CacheEntry}
 */
function entryOf(record, state) {
  return { record, observedAt: OBSERVED, state };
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
 * @returns {string} the matched element's text, whitespace collapsed.
 */
function textOf(scope, selector) {
  return (one(scope, selector).textContent ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Return chip classes other than the shared Label class.
 *
 * @param {Element} label
 * @returns {string}
 */
function chipColor(label) {
  return (label.getAttribute('class') ?? '')
    .split(/\s+/)
    .filter((name) => name !== '' && name !== 'Label')
    .join(' ');
}

/**
 * Format each chip as text followed by its classes in brackets.
 *
 * @param {Element} row
 * @returns {string}
 */
function chipLine(row) {
  return Array.from(one(row, '.bghsa-list-chips').querySelectorAll('span.Label'))
    .map((label) => {
      const text = (label.textContent ?? '').replace(/\s+/g, ' ').trim();
      return `${text}[${chipColor(label)}]`;
    })
    .join(' | ');
}

/**
 * @param {Element} row
 * @returns {string[]} The columns after the title, in display order.
 */
function cellsOf(row) {
  return Array.from(row.children)
    .slice(1)
    .map((cell) => {
      if (cell.querySelector('.bghsa-list-owners') !== null) return 'owners';
      if (cell.classList.contains('bghsa-list-state')) return 'state';
      if (cell.classList.contains('bghsa-list-observed')) return 'observed';
      return cell.getAttribute('class') ?? '';
    });
}

/**
 * @param {Document} doc
 * @returns {Element[]} the extension's rows.
 */
function tableRows(doc) {
  return Array.from(doc.querySelectorAll(`#${table.ROOT_ID} li.bghsa-list-row`));
}

/**
 * @param {Document} doc
 * @param {Record<string, unknown>} [held] What the cache holds for this render.
 * @returns {Promise<Element>} the table this page renders to.
 */
async function render(doc, held = {}) {
  cache.setStorage(fakeStorage(held));
  const root = await table.render(doc);
  if (root === null) throw new Error('the page offered no anchor');
  return root;
}

/**
 * @param {Document} doc
 * @returns {HTMLElement} the toggle between the two views.
 */
function toggleIn(doc) {
  return /** @type {HTMLElement} */ (
    /** @type {unknown} */ (one(doc, `#${table.ROOT_ID} .bghsa-list-toggle`))
  );
}

test("a triage row carries what GitHub's row carried, from the list markup alone", async () => {
  const doc = listPage('list-page-triage.html');
  await render(doc);

  const rows = tableRows(doc);
  assert.ok(rows.length === 1, `rows on the triage page: ${rows.length}`);
  const row = /** @type {Element} */ (rows[0]);

  const link = one(row, 'a.Link--primary');
  const title = (link.textContent ?? '').trim();
  assert.ok(
    title === 'Path traversal in drawer handler allows reading arbitrary files',
    `title: ${title}`
  );
  const href = link.getAttribute('href');
  assert.ok(
    href === '/git-utensils/Spoon-Knife/security/advisories/GHSA-jmvx-2wfw-xfgj',
    `href: ${href}`
  );

  const meta = textOf(row, '.bghsa-list-meta');
  assert.ok(meta === 'GHSA-jmvx-2wfw-xfgj opened 2026-08-25 by prakleumas', `meta line: ${meta}`);

  const state = textOf(row, '.bghsa-list-state');
  assert.ok(state === 'Triage', `state: ${state}`);

  // The fixture supplies Label--orange. The scoring is unconfirmed,
  // which adds bghsa-dim.
  const chips = chipLine(row);
  assert.ok(chips === 'High[Label--orange bghsa-dim]', `chips with nothing read: ${chips}`);

  // Seeing a list row does not count as reading the advisory.
  const observed = textOf(row, '.bghsa-list-observed');
  assert.ok(observed === 'Not read', `observed: ${observed}`);

  assert.ok(row.querySelector('.bghsa-list-owners') === null, 'an unowned row shows no owner icon');
});

test('a cached advisory read fills the triage row', async () => {
  const doc = listPage('list-page-triage.html');
  await render(doc, { [keyFor('GHSA-jmvx-2wfw-xfgj')]: entryOf(TRIAGE_RECORD, 'triage') });

  const row = /** @type {Element} */ (tableRows(doc)[0]);
  const chips = chipLine(row);
  assert.ok(
    chips ===
      'Awaiting reporter[Label--secondary bghsa-tone-attention] |' +
        ' Backports 1 of 1[Label--secondary bghsa-tone-success-muted] |' +
        ' High, unconfirmed[Label--orange bghsa-dim] |' +
        ' Embargo lifts 2026-09-30[Label--secondary bghsa-tone-attention]',
    `chips from the cached read: ${chips}`
  );

  const owner = one(row, '.bghsa-list-owners a');
  const ownerHref = owner.getAttribute('href');
  assert.ok(ownerHref === '/samuelkarp', `owner link: ${ownerHref}`);
  const avatar = one(owner, 'img.avatar.avatar-user');
  const alt = avatar.getAttribute('alt');
  assert.ok(alt === '@samuelkarp', `owner avatar alt text: ${alt}`);
  const title = avatar.getAttribute('title');
  assert.ok(title === 'samuelkarp', `owner avatar title: ${title}`);
  const width = avatar.getAttribute('width');
  assert.ok(width === '20', `owner avatar width: ${width}`);
  // Snapshots store owner logins. GitHub redirects login-based avatar URLs
  // to account-ID URLs.
  const src = avatar.getAttribute('src');
  assert.ok(
    src === 'https://github.com/samuelkarp.png?size=40',
    `owner avatar source: ${src}`
  );

  const observed = textOf(row, '.bghsa-list-observed');
  assert.ok(observed === 'Observed 2026-08-26 10:00 UTC', `observed: ${observed}`);
});

/**
 * @param {unknown} record
 * @param {string} commentId The comment ID to update.
 * @param {Record<string, string>} scoring
 * @returns {unknown}
 */
function withScoringConfirmed(record, commentId, scoring) {
  const copy = /** @type {import('../src/common/parse-detail.js').ParsedDetail} */ (
    structuredClone(/** @type {object} */ (record))
  );
  const comment = copy.comments.find((entry) => entry.id === commentId);
  if (comment === undefined || comment.stateComment === null) {
    throw new Error(`no snapshot on comment ${commentId}`);
  }
  const snapshot = JSON.parse(comment.stateComment.raw);
  snapshot.confirmed.scoring = scoring;
  comment.stateComment.raw = JSON.stringify(snapshot, null, 2);
  return copy;
}

test('a severity a maintainer confirmed reads confirmed on a cached row', async () => {
  const stored = /** @type {import('../src/common/parse-detail.js').ParsedDetail} */ (
    TRIAGE_RECORD
  );
  // Scoring confirmation covers both severity and vector in trusted comment 282847.
  const record = withScoringConfirmed(TRIAGE_RECORD, '282847', {
    by: 'samuelkarp',
    at: '2026-08-25T18:04:11Z',
    fp: await schema.scoringFingerprint(stored.severityField, stored.cvssV3),
  });

  const doc = listPage('list-page-triage.html');
  await render(doc, { [keyFor('GHSA-jmvx-2wfw-xfgj')]: entryOf(record, 'triage') });

  const row = /** @type {Element} */ (tableRows(doc)[0]);
  const severity = Array.from(
    one(row, '.bghsa-list-chips').querySelectorAll(
      `span.Label[${chips.SUBJECT_ATTRIBUTE}="${chips.SEVERITY_SUBJECT}"]`
    )
  ).map(
    (label) => `${(label.textContent ?? '').replace(/\s+/g, ' ').trim()}[${chipColor(label)}]`
  );
  assert.ok(
    severity.length === 1 && severity[0] === 'High[Label--orange bghsa-fill]',
    `the severity chip with the scoring confirmed: ${severity.join(' | ')}` +
      ` (every chip on the row: ${chipLine(row)})`
  );
});

test('a score whose vector moved since it was confirmed reads unconfirmed on a cached row', async () => {
  const stored = /** @type {import('../src/common/parse-detail.js').ParsedDetail} */ (
    TRIAGE_RECORD
  );

  /**
   * Render the severity chip with a confirmation for the supplied vector.
   *
   * @param {string | null} vector The confirmed vector.
   * @returns {Promise<string>}
   */
  const severityChipFor = async (vector) => {
    const record = withScoringConfirmed(TRIAGE_RECORD, '282847', {
      by: 'samuelkarp',
      at: '2026-08-25T18:04:11Z',
      fp: await schema.scoringFingerprint(stored.severityField, vector),
    });
    const doc = listPage('list-page-triage.html');
    await render(doc, { [keyFor('GHSA-jmvx-2wfw-xfgj')]: entryOf(record, 'triage') });
    const row = /** @type {Element} */ (tableRows(doc)[0]);
    const found = Array.from(
      one(row, '.bghsa-list-chips').querySelectorAll(
        `span.Label[${chips.SUBJECT_ATTRIBUTE}="${chips.SEVERITY_SUBJECT}"]`
      )
    ).map(
      (label) => `${(label.textContent ?? '').replace(/\s+/g, ' ').trim()}[${chipColor(label)}]`
    );
    if (found.length !== 1) {
      throw new Error(
        `the row drew ${found.length} severity chips: ${found.join(' | ')}` +
          ` (every chip on the row: ${chipLine(row)})`
      );
    }
    return /** @type {string} */ (found[0]);
  };

  // Change only the vector to invalidate the scoring confirmation.
  const bound = await severityChipFor(stored.cvssV3);
  const moved = await severityChipFor('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:H/A:N');

  assert.ok(
    moved === 'High, unconfirmed[Label--orange bghsa-dim]' && bound !== moved,
    `the severity chip bound to the stored score: ${bound};` +
      ` bound to a score that moved: ${moved}`
  );
});

test('the cells beside a row are the owners, the state, and the observation', async () => {
  const doc = listPage('list-page-triage.html');
  await render(doc, { [keyFor('GHSA-jmvx-2wfw-xfgj')]: entryOf(TRIAGE_RECORD, 'triage') });

  const row = /** @type {Element} */ (tableRows(doc)[0]);
  assert.deepStrictEqual(cellsOf(row), ['owners', 'state', 'observed']);
});

test('an owner login is encoded the same way in the link and the avatar', () => {
  const doc = /** @type {Document} */ (
    /** @type {unknown} */ (parseHTML('<!doctype html><html><body></body></html>').document)
  );
  // Logins from state comments require escaping in both avatar and profile URLs.
  const box = table.buildOwners(doc, ['a b/c?d#e']);
  const link = one(box, 'a');
  const href = link.getAttribute('href');
  assert.ok(href === '/a%20b%2Fc%3Fd%23e', `owner link: ${href}`);
  const src = one(link, 'img').getAttribute('src');
  assert.ok(
    src === 'https://github.com/a%20b%2Fc%3Fd%23e.png?size=40',
    `owner avatar source: ${src}`
  );
});

const OPEN_PATCH = {
  cloneUrl: null,
  repository: 'git-utensils/Spoon-Knife-ghsa-fork',
  deleteUrl: null,
  pullRequests: [
    {
      number: 1,
      url: null,
      title: 'Fix it',
      state: 'open',
      baseRef: 'main',
      headRef: 'fix',
      author: 'samuelkarp',
      openedAt: '2026-08-26T00:00:00Z',
      assignees: [],
    },
  ],
};

/**
 * @param {unknown} record A cached advisory read.
 * @param {unknown} fork The replacement fork.
 * @returns {unknown} that read with its fork replaced, leaving the original as
 *   it was.
 */
function withFork(record, fork) {
  return { ...structuredClone(/** @type {object} */ (record)), fork };
}

/**
 * @param {Document} doc
 * @returns {string} how the first row's state chip is colored.
 */
function stateChipColor(doc) {
  const row = /** @type {Element} */ (tableRows(doc)[0]);
  return chipColor(one(row, '.bghsa-list-state span.Label'));
}

/**
 * @param {Document} doc
 * @returns {string} the chips under the first row's title, as `chipLine` reads
 *   them.
 */
function chipsIn(doc) {
  return chipLine(/** @type {Element} */ (tableRows(doc)[0]));
}

test('the stylesheet carries a rule for every color the chips invent', () => {
  // Extension tone classes require stylesheet rules.
  for (const name of [
    'bghsa-tone-attention',
    'bghsa-tone-danger',
    'bghsa-tone-done',
    'bghsa-tone-success',
    'bghsa-tone-success-muted',
    'bghsa-fill',
    'bghsa-dim',
  ]) {
    assert.ok(table.STYLE_TEXT.includes(`.${name} {`), `no rule defines .${name}`);
  }
});

test('the patch chips stand on a draft and the state chip stays dimmed', async () => {
  const unread = listPage('list-page-draft.html');
  await render(unread);
  assert.ok(chipsIn(unread) === '', `a draft nothing has been read on: ${chipsIn(unread)}`);
  assert.ok(
    stateChipColor(unread) === 'Label--secondary',
    `the state chip on a draft nothing has been read on: ${stateChipColor(unread)}`
  );

  const waiting = listPage('list-page-draft.html');
  await render(waiting, { [keyFor('GHSA-5hg2-rfq2-8fm5')]: entryOf(withFork(DRAFT_RECORD, null), 'draft') });
  assert.ok(
    chipsIn(waiting) ===
      'Blocked on us[Label--secondary bghsa-tone-danger] |' +
        ' No patch yet[Label--secondary bghsa-tone-danger]',
    `a draft whose fork holds no pull request: ${chipsIn(waiting)}`
  );
  assert.ok(
    stateChipColor(waiting) === 'Label--secondary',
    `the state chip on a draft with no patch: ${stateChipColor(waiting)}`
  );

  const patched = listPage('list-page-draft.html');
  await render(patched, {
    [keyFor('GHSA-5hg2-rfq2-8fm5')]: entryOf(withFork(DRAFT_RECORD, OPEN_PATCH), 'draft'),
  });
  assert.ok(
    chipsIn(patched) ===
      'Blocked on us[Label--secondary bghsa-tone-danger] |' +
        ' Patch in review[Label--secondary bghsa-tone-attention]',
    `a draft whose fork holds an open pull request: ${chipsIn(patched)}`
  );
  assert.ok(
    stateChipColor(patched) === 'Label--secondary',
    `the state chip on a draft under patch: ${stateChipColor(patched)}`
  );

  // Patch chips apply to draft advisories.
  const triage = listPage('list-page-triage.html');
  await render(triage, {
    [keyFor('GHSA-jmvx-2wfw-xfgj')]: entryOf(withFork(TRIAGE_RECORD, OPEN_PATCH), 'triage'),
  });
  assert.ok(
    chipsIn(triage) ===
      'Awaiting reporter[Label--secondary bghsa-tone-attention] |' +
        ' Backports 0 of 1[Label--secondary bghsa-tone-attention] |' +
        ' High, unconfirmed[Label--orange bghsa-dim] |' +
        ' Embargo lifts 2026-09-30[Label--secondary bghsa-tone-attention]',
    `a triage advisory whose fork holds an open pull request: ${chipsIn(triage)}`
  );

  const untouched = listPage('list-page-triage.html');
  await render(untouched, {
    [keyFor('GHSA-jmvx-2wfw-xfgj')]: entryOf(withFork(TRIAGE_RECORD, null), 'triage'),
  });
  assert.ok(
    chipsIn(untouched) === chipsIn(triage),
    `a triage advisory whose fork holds nothing: ${chipsIn(untouched)}`
  );
  assert.ok(
    stateChipColor(untouched) === 'Label--secondary',
    `the state chip on a triage advisory: ${stateChipColor(untouched)}`
  );
});

test("the table holds GitHub's segmented control, rows, and query form out of view", async () => {
  const doc = listPage('list-page-triage.html');
  await render(doc);

  const container = one(doc, '#advisories');
  const controls = table.nativeControls(container);
  assert.ok(controls.length === 3, `controls the table hides: ${controls.length}`);

  const box = /** @type {Element} */ (controls[0]);
  assert.ok(box.querySelector('segmented-control') !== null, 'the hidden Box holds the tabs');
  assert.ok(
    box.querySelector('div.Box-row--drag-hide') !== null,
    "the hidden Box holds GitHub's rows, so restoring them is one act"
  );
  const filter = /** @type {Element} */ (controls[1]);
  assert.ok(
    filter.tagName.toLowerCase() === 'repository-advisories-filter',
    `the second control: ${filter.tagName}`
  );
  const paging = /** @type {Element} */ (controls[2]);
  assert.ok(
    paging.classList.contains('paginate-container'),
    `the third control: ${paging.className}`
  );
  assert.strictEqual(
    paging.closest('div.Box'),
    null,
    'GitHub keeps its pagination outside the Box, which is why hiding the Box misses it'
  );

  for (const control of controls) {
    assert.ok(
      control.classList.contains(table.HIDDEN_CLASS),
      `${control.tagName} is out of view while the table shows`
    );
    assert.ok(
      control.closest(`#${table.ROOT_ID}`) === null,
      'the table never hides anything of its own'
    );
  }
});

test('a surface beside the table gets a place on the bar and every view change', async () => {
  /** @type {string[]} */
  const told = [];
  /** @type {import('../src/list/table.js').Surface} */
  const surface = {
    control: (doc) => {
      const node = doc.createElement('button');
      node.className = 'probe-control';
      node.textContent = 'Probe';
      node.addEventListener('click', () => {
        table.setViewMode(doc, table.viewMode(doc) === 'probe' ? table.VIEW_TABLE : 'probe');
        table.applyVisibility(doc);
      });
      return node;
    },
    show: (_doc, mode) => told.push(mode),
  };
  table.addSurface(surface);
  try {
    const doc = listPage('list-page-triage.html');
    await render(doc);
    assert.ok(
      one(doc, '.probe-control').closest(`#${table.ROOT_ID} .bghsa-list-bar`) !== null,
      'the control sits on the bar'
    );
    assert.deepStrictEqual(told, [table.VIEW_TABLE], `told after the first render: ${told}`);

    const box = one(doc, `#${table.ROOT_ID} .bghsa-list-box`);
    const nativeBox = /** @type {Element} */ (table.nativeControls(one(doc, '#advisories'))[0]);

    /** @type {HTMLElement} */ (/** @type {unknown} */ (one(doc, '.probe-control'))).click();
    assert.deepStrictEqual(told, [table.VIEW_TABLE, 'probe'], `told after the probe: ${told}`);
    assert.ok(box.classList.contains(table.HIDDEN_CLASS), 'the table gives way to the surface');
    assert.ok(
      nativeBox.classList.contains(table.HIDDEN_CLASS),
      "GitHub's view stays out of the way of the surface"
    );
    assert.strictEqual(table.showingNative(doc), false, 'the surface is not GitHub\'s view');
    assert.strictEqual(
      (toggleIn(doc).textContent ?? '').trim(),
      table.SHOW_GITHUB,
      "the GitHub toggle still offers GitHub's view"
    );

    toggleIn(doc).click();
    assert.strictEqual(table.viewMode(doc), table.VIEW_NATIVE, 'the surface gave way');
    assert.ok(!nativeBox.classList.contains(table.HIDDEN_CLASS), "GitHub's view is back");
    toggleIn(doc).click();
    assert.strictEqual(table.viewMode(doc), table.VIEW_TABLE, 'the table is back');
    assert.ok(!box.classList.contains(table.HIDDEN_CLASS), 'the table is in view');
    assert.deepStrictEqual(
      told,
      [table.VIEW_TABLE, 'probe', table.VIEW_NATIVE, table.VIEW_TABLE],
      `told over the cycle: ${told}`
    );
  } finally {
    table.surfaces.splice(table.surfaces.indexOf(surface), 1);
  }
});

test('injecting twice leaves one table and one stylesheet', async () => {
  const doc = listPage('list-page-triage.html');
  await render(doc);
  await render(doc);

  const roots = doc.querySelectorAll(`#${table.ROOT_ID}`).length;
  assert.ok(roots === 1, `tables after two injections: ${roots}`);
  const styles = doc.querySelectorAll(`style#${table.STYLE_ID}`).length;
  assert.ok(styles === 1, `stylesheets after two injections: ${styles}`);
  const rows = tableRows(doc).length;
  assert.ok(rows === 1, `rows after two injections: ${rows}`);
});

test('a render after GitHub replaced the subtree puts the table back', async () => {
  const doc = listPage('list-page-triage.html');
  await render(doc);

  const frame = one(doc, '#repo-content-turbo-frame');
  const fresh = /** @type {Document} */ (
    /** @type {unknown} */ (parseHTML(`<div>${fixture('list-page-triage.html')}</div>`).document)
  );
  one(doc, '#advisories').replaceWith(one(fresh, '#advisories'));

  assert.ok(doc.getElementById(table.ROOT_ID) === null, 'the replacement took the table with it');
  assert.ok(table.outOfPlace(doc), 'the document is asking for a pass');
  assert.ok(frame.querySelector('#advisories') !== null, 'the fresh list is in the frame');

  await render(doc);
  const roots = doc.querySelectorAll(`#${table.ROOT_ID}`).length;
  assert.ok(roots === 1, `tables after the replacement: ${roots}`);
  const rows = tableRows(doc).length;
  assert.ok(rows === 1, `rows after the replacement: ${rows}`);
});

test('a table left behind at the wrong place is put back', async () => {
  const doc = listPage('list-page-triage.html');
  const root = await render(doc);
  assert.ok(!table.outOfPlace(doc), 'a fresh injection sits at the anchor');

  one(doc, '#advisories').append(root);
  assert.ok(table.outOfPlace(doc), 'a table moved off the anchor is out of place');

  await render(doc);
  assert.ok(!table.outOfPlace(doc), 'the pass put it back');
  const roots = doc.querySelectorAll(`#${table.ROOT_ID}`).length;
  assert.ok(roots === 1, `tables after the pass: ${roots}`);
});

test('parse-list cannot read the table the extension inserts', async () => {
  const doc = listPage('list-page-triage.html');
  const before = parseList.parseList(doc);
  if (before === null) throw new Error('the fixture is not a list page');

  const root = await render(doc);

  const after = parseList.parseList(doc);
  if (after === null) throw new Error('the injected page stopped reading as a list page');
  assert.ok(after.rows.length === before.rows.length, `rows re-read: ${after.rows.length}`);
  const title = after.rows[0]?.title ?? null;
  assert.ok(title === (before.rows[0]?.title ?? null), `the row re-read: ${title}`);
  assert.ok(after.tabs.length === before.tabs.length, `tabs re-read: ${after.tabs.length}`);
  assert.ok(after.next === null, 'the table adds no next page');

  // Extension rows must omit the selectors used to identify GitHub list rows.
  const matched = root.querySelectorAll(table.PARSED_SELECTORS.join(', ')).length;
  assert.ok(matched === 0, `nodes in the table the parser would read: ${matched}`);
});

test('the CVE a row carries is the one the advisory read names', async () => {
  /** @type {Array<[string, Record<string, unknown>, string | null, boolean]>} */
  const wanted = [
    ['GHSA-aaaa-aaaa-aaaa', { cveId: 'CVE-2026-12345' }, 'CVE-2026-12345', true],
    [
      'GHSA-bbbb-bbbb-bbbb',
      {
        cveId: null,
        timeline: [
          { id: null, actor: 'samuelkarp', at: '2026-08-20T00:00:00Z', text: 'samuelkarp requested a CVE' },
        ],
      },
      'CVE requested',
      false,
    ],
    ['GHSA-cccc-cccc-cccc', { cveId: null, cveSelection: 'not_applicable' }, 'CVE not applicable', false],
    ['GHSA-dddd-dddd-dddd', { cveId: null, cveSelection: null }, null, false],
  ];

  const storage = fakeStorage();
  cache.setStorage(storage);
  try {
    for (const [ghsaId, fields] of wanted) {
      const held = /** @type {Record<string, unknown>} */ (TRIAGE_RECORD);
      await cache.putAdvisory({ ...REF, ghsaId }, { ...held, ghsaId, ...fields }, {
        storage,
        at: OBSERVED,
      });
    }
    /** @type {import('../src/common/parse-list.js').ParsedList} */
    const parsed = {
      ...REF,
      rows: wanted.map(([ghsaId]) => listRow(String(ghsaId), '2026-08-01T00:00:00Z')),
      tabs: [],
      selectedState: 'triage',
      next: null,
      openCount: wanted.length,
    };
    const view = await table.readView(parsed, { at: AT });
    for (const [ghsaId, , cve, assigned] of wanted) {
      const row = view.rows.find((each) => each.ghsaId === ghsaId);
      assert.ok(row?.read === true, `${ghsaId} was not read`);
      assert.strictEqual(row?.cve, cve, `${ghsaId} carries another CVE`);
      assert.strictEqual(row?.cveAssigned, assigned, `${ghsaId} reads another CVE state`);
    }
  } finally {
    cache.setStorage(null);
  }
});

test('the default order puts the longest waiting first', async () => {
  /** @type {import('../src/common/parse-list.js').ParsedList} */
  const parsed = {
    ...REF,
    rows: [
      listRow('GHSA-bbbb-bbbb-bbbb', '2026-08-20T00:00:00Z'),
      listRow('GHSA-aaaa-aaaa-aaaa', '2026-08-01T00:00:00Z'),
      listRow('GHSA-cccc-cccc-cccc', '2026-08-10T00:00:00Z'),
    ],
    tabs: [],
    selectedState: 'triage',
    next: null,
    openCount: 3,
  };
  cache.setStorage(fakeStorage());
  const view = await table.readView(parsed, { at: AT });
  const order = view.rows.map((row) => row.ghsaId).join(' ');
  assert.ok(
    order === 'GHSA-aaaa-aaaa-aaaa GHSA-cccc-cccc-cccc GHSA-bbbb-bbbb-bbbb',
    `default order: ${order}`
  );
});

/**
 * @param {string} ghsaId
 * @param {string} openedAt
 * @returns {import('../src/common/parse-list.js').ListRow}
 */
function listRow(ghsaId, openedAt) {
  return {
    ghsaId,
    owner: REF.owner,
    repo: REF.repo,
    href: `/${REF.owner}/${REF.repo}/security/advisories/${ghsaId}`,
    title: ghsaId,
    state: 'Triage',
    severity: null,
    severityLabel: null,
    severityClass: null,
    openedAt,
    reporter: 'prakleumas',
  };
}

/**
 * @param {Partial<import('../src/list/table.js').TableRow>} [changes]
 * @returns {import('../src/list/table.js').TableRow}
 */
function rowWith(changes = {}) {
  return { ...table.unreadRow(listRow('GHSA-aaaa-aaaa-aaaa', '2026-08-01T00:00:00Z'), AT), ...changes };
}

/**
 * @param {Partial<import('../src/list/table.js').TableRow>} [changes]
 * @returns {string}
 */
function chipsOf(changes = {}) {
  return table
    .chipsFor(rowWith(changes))
    .map((spec) => {
      /** @type {string[]} */
      const marks = [];
      if (spec.tone !== undefined) marks.push(spec.tone);
      if (spec.severityClass !== undefined && spec.severityClass !== null) {
        marks.push(spec.severityClass);
      }
      if (spec.fill === true) marks.push('fill');
      if (spec.dim === true) marks.push('dim');
      return marks.length === 0 ? spec.text : `${spec.text}[${marks.join(' ')}]`;
    })
    .join(' | ');
}

test('a chip stands for a condition that holds and is absent when it does not', () => {
  const none = chipsOf();
  assert.ok(none === '', `a row with nothing to say: ${none}`);

  const unread = chipsOf({ triage: 'evaluating' });
  assert.ok(unread === '', `a row nothing has been read on: ${unread}`);

  const reviewed = chipsOf({ read: true, neverReviewed: true });
  assert.ok(reviewed === 'Never reviewed[danger]', `never reviewed: ${reviewed}`);

  const activity = chipsOf({ read: true, newActivity: true });
  assert.ok(activity === 'New activity[attention]', `new activity: ${activity}`);

  const blocked = chipsOf({ read: true });
  assert.ok(
    blocked === 'Blocked on us[danger]',
    `a row nobody has triaged still says which side it waits on: ${blocked}`
  );

  const evaluating = chipsOf({ read: true, triage: 'evaluating' });
  assert.ok(
    evaluating === 'Evaluating[danger]',
    `what a maintainer owes is loud: ${evaluating}`
  );

  const asked = chipsOf({ read: true, triage: 'awaiting maintainer input' });
  assert.ok(
    asked === 'Awaiting maintainer input[danger]',
    `a maintainer was asked for something: ${asked}`
  );

  const reporter = chipsOf({ read: true, triage: 'awaiting reporter' });
  assert.ok(
    reporter === 'Awaiting reporter[attention]',
    `what the reporter owes is quieter: ${reporter}`
  );

  // New reporter activity adds a derived chip before the stored triage value.
  const both = chipsOf({ read: true, newActivity: true, triage: 'evaluating' });
  assert.ok(
    both === 'New activity[attention] | Evaluating[danger]',
    `a reporter who spoke while a maintainer was evaluating: ${both}`
  );
});

test('the severity chip marks the unconfirmed case and no other', () => {
  const unread = chipsOf({ severityLabel: 'Critical' });
  assert.ok(unread === 'Critical[dim]', `nothing read, so nobody has confirmed it: ${unread}`);

  const unconfirmed = chipsOf({ read: true, severityLabel: 'Critical' });
  assert.ok(
    unconfirmed === 'Blocked on us[danger] | Critical, unconfirmed[dim]',
    `severity nobody confirmed: ${unconfirmed}`
  );

  const confirmed = chipsOf({ read: true, severityLabel: 'Low', severityConfirmed: true });
  assert.ok(
    confirmed === 'Blocked on us[danger] | Low[fill]',
    `severity a maintainer confirmed: ${confirmed}`
  );

  const noSeverity = chipsOf({ read: true, severityConfirmed: true });
  assert.ok(noSeverity === 'Blocked on us[danger]', `no severity set: ${noSeverity}`);
});

test('the severity chip takes the class GitHub painted, not one off the level', () => {
  // Pair Critical with Label--orange to check that the supplied class is preserved.
  const carried = chipsOf({
    read: true,
    severityLabel: 'Critical',
    severityClass: 'Label--orange',
    severityConfirmed: true,
  });
  assert.ok(
    carried === 'Blocked on us[danger] | Critical[Label--orange fill]',
    `the class GitHub painted: ${carried}`
  );

  const dimmed = chipsOf({ read: true, severityLabel: 'Critical', severityClass: 'Label--orange' });
  assert.ok(
    dimmed === 'Blocked on us[danger] | Critical, unconfirmed[Label--orange dim]',
    `the same class, held back while nobody has confirmed it: ${dimmed}`
  );

  const bare = chipsOf({ read: true, severityLabel: 'Critical', severityConfirmed: true });
  assert.ok(
    bare === 'Blocked on us[danger] | Critical[fill]',
    `no class on GitHub's chip: ${bare}`
  );
});

test('a confirmed severity is drawn filled and an unconfirmed one is not', () => {
  const { doc } = tableOver([
    sortRow('GHSA-aaaa-aaaa-aaaa', {
      read: true,
      severity: 'high',
      severityLabel: 'High',
      severityClass: 'Label--orange',
      severityConfirmed: true,
    }),
    sortRow('GHSA-bbbb-bbbb-bbbb', {
      read: true,
      severity: 'high',
      severityLabel: 'High',
      severityClass: 'Label--orange',
    }),
  ]);
  const drawn = tableRows(doc).map(chipLine);
  assert.ok(
    drawn[0]?.endsWith('High[Label--orange bghsa-fill]') === true,
    `the chip of a severity a maintainer confirmed: ${drawn[0]}`
  );
  assert.ok(
    drawn[1]?.endsWith('High, unconfirmed[Label--orange bghsa-dim]') === true,
    `the chip of a severity nobody has confirmed: ${drawn[1]}`
  );
});

test('the CVE, patch, backport, and embargo chips read what the advisory holds', () => {
  const assigned = chipsOf({ read: true, cve: 'CVE-2026-12345', cveAssigned: true });
  assert.ok(
    assigned === 'Blocked on us[danger] | CVE-2026-12345[success-muted]',
    `an assigned CVE: ${assigned}`
  );

  const requested = chipsOf({ read: true, cve: 'CVE requested' });
  assert.ok(requested === 'Blocked on us[danger] | CVE requested', `a requested CVE: ${requested}`);

  const inapplicable = chipsOf({ read: true, cve: 'CVE not applicable' });
  assert.ok(
    inapplicable === 'Blocked on us[danger] | CVE not applicable',
    `a CVE marked not applicable: ${inapplicable}`
  );

  const unassigned = chipsOf({ read: true, cve: 'CVE pending review' });
  assert.ok(
    unassigned === 'Blocked on us[danger] | CVE pending review',
    `a CVE chip is green only for an assigned CVE: ${unassigned}`
  );

  const draft = { read: true, state: 'Draft' };

  const none = chipsOf({ ...draft, patch: 'No patch yet' });
  assert.ok(
    none === 'Blocked on us[danger] | No patch yet[danger]',
    `a draft nobody has patched: ${none}`
  );

  const inReview = chipsOf({ ...draft, patch: 'Patch in review' });
  assert.ok(
    inReview === 'Blocked on us[danger] | Patch in review[attention]',
    `a patch under review: ${inReview}`
  );

  // An unrecognized pull request state makes patch status unknown.
  const unjudged = chipsOf({ ...draft, patch: 'Unknown' });
  assert.ok(unjudged === 'Blocked on us[danger] | Unknown', `a patch state nobody read: ${unjudged}`);

  for (const held of [
    { patch: 'No patch yet' },
    { patch: 'Patch in review' },
    { patch: 'Unknown' },
  ]) {
    const triage = chipsOf({ read: true, state: 'Triage', ...held });
    assert.ok(
      triage === 'Blocked on us[danger]',
      `a triage advisory holding ${JSON.stringify(held)}: ${triage}`
    );
  }

  const backports = chipsOf({ read: true, backportTargets: 3, backportsDone: 2 });
  assert.ok(
    backports === 'Blocked on us[danger] | Backports 2 of 3[attention]',
    `backports short of the targets set: ${backports}`
  );

  const complete = chipsOf({ read: true, backportTargets: 3, backportsDone: 3 });
  assert.ok(
    complete === 'Blocked on us[danger] | Backports 3 of 3[success-muted]',
    `every target carries an open pull request: ${complete}`
  );

  const untargeted = chipsOf({ read: true, backportTargets: 0, backportsDone: 0 });
  assert.ok(untargeted === 'Blocked on us[danger]', `no backport targets set: ${untargeted}`);

  const embargo = chipsOf({ read: true, embargo: true, embargoLift: '2026-09-30' });
  assert.ok(
    embargo === 'Blocked on us[danger] | Embargo lifts 2026-09-30[attention]',
    `an embargo in force: ${embargo}`
  );

  const undated = chipsOf({ read: true, embargo: true });
  assert.ok(
    undated === 'Blocked on us[danger] | Embargo, no lift date[attention]',
    `an embargo with no date: ${undated}`
  );

  // Embargo chips must express overdue status in text as well as color.
  const overdue = chipsOf({ read: true, embargo: true, embargoLift: '2026-08-01', embargoOverdue: true });
  assert.ok(
    overdue === 'Blocked on us[danger] | Embargo overdue since 2026-08-01[danger]',
    `an embargo a maintainer has to act on: ${overdue}`
  );
});

/**
 * @param {readonly {branch: string, open: boolean}[]} branches
 * @returns {import('../src/common/derive.js').PatchState}
 */
function branchesOf(branches) {
  return {
    hasFork: true,
    pullRequests: [],
    branches: branches.map((entry) => ({ branch: entry.branch, pullRequests: [], open: entry.open })),
    open: [],
    unknown: [],
    incomplete: false,
  };
}

// GitHub lists only open fork pull requests. Backport progress counts
// prepared targets (REQUIREMENTS.md section 6).
test('backport progress counts the targets holding an open pull request', () => {
  const patch = branchesOf([
    { branch: 'release/1.0', open: false },
    { branch: 'release/1.1', open: true },
    { branch: 'release/1.2', open: true },
    { branch: 'release/1.3', open: false },
  ]);
  const targets = ['release/1.0', 'release/1.1', 'release/1.2', 'release/1.3'];
  const done = table.backportsDoneIn(patch, targets);
  assert.ok(done === 2, `two of the four targets hold an open pull request: ${done}`);
});

test('a branch the fork patches that nobody asked for is not backport progress', () => {
  const patch = branchesOf([
    { branch: 'main', open: true },
    { branch: 'release/1.1', open: true },
  ]);
  const done = table.backportsDoneIn(patch, ['release/1.1', 'release/1.2']);
  assert.ok(done === 1, `only the asked-for branch counts: ${done}`);
});

test('a page that is not an advisory list gets no table', async () => {
  const doc = /** @type {Document} */ (
    /** @type {unknown} */ (parseHTML('<!doctype html><html><body><div id="x"></div></body></html>').document)
  );
  cache.setStorage(fakeStorage());
  const root = await table.render(doc);
  assert.ok(root === null, 'nothing to render into');
  assert.ok(doc.getElementById(table.ROOT_ID) === null, 'and nothing rendered');
});

/**
 * @param {{ owner: string, repo: string, state: string, ids: readonly string[], next?: string }} page
 * @returns {string}
 */
function listHtml(page) {
  const label = /** @type {string} */ (parseList.STATES[page.state]);
  const base = `/${page.owner}/${page.repo}/security/advisories`;
  const tabs = Object.entries(parseList.STATES)
    .map(
      ([state, name]) =>
        `<li><a href="${base}?state=${state}"${
          state === page.state ? ' aria-current="true"' : ''
        }>1 ${name}</a></li>`
    )
    .join('');
  const rows = page.ids
    .map(
      (id) =>
        '<div class="Box-row Box-row--drag-hide">' +
        `<a class="Link--primary" href="${base}/${id}">Title ${id}</a>` +
        `<span class="tooltipped" aria-label="${label} advisory"></span>` +
        '<span class="opened-by">opened <relative-time datetime="2026-08-01T00:00:00Z">' +
        '</relative-time> by <a class="author" href="/prakleumas">prakleumas</a></span>' +
        '</div>'
    )
    .join('');
  const next = page.next === undefined ? '' : `<a rel="next" href="${page.next}">Next</a>`;
  return (
    `<div id="advisories"><segmented-control><ul>${tabs}</ul></segmented-control>` +
    `<div class="Box">${rows}</div>${next}</div>`
  );
}

/**
 * @param {string} ghsaId
 * @param {string} state
 * @param {string} [severity]
 * @param {string} [severityClass] The modifier GitHub paints the severity chip
 *   with, and the empty string for a chip carrying none.
 * @returns {string}
 */
function detailHtml(ghsaId, state, severity = 'High', severityClass = '') {
  const modifiers = severityClass === '' ? '' : ` ${severityClass}`;
  return (
    '<!doctype html><html><body><div class="gh-header-meta">' +
    `<span class="State">${state}</span>` +
    `<span class="Label Label--large${modifiers}" title="Severity: ${severity}">${severity}</span>` +
    `<span class="user-select-contain">${ghsaId}</span>` +
    '</div></body></html>'
  );
}

/**
 * @param {string} ghsaId
 * @param {string} state
 * @param {string} [severity]
 * @returns {unknown} that advisory as the cache holds it.
 */
function storedDetail(ghsaId, state, severity) {
  const doc = /** @type {Document} */ (
    /** @type {unknown} */ (parseHTML(detailHtml(ghsaId, state, severity)).document)
  );
  const record = parseDetail.parseDetail(doc);
  if (record === null) throw new Error(`${ghsaId} did not read as an advisory`);
  return JSON.parse(JSON.stringify(record));
}

/**
 * @param {Record<string, string>} pages
 */
function fakeFetch(pages) {
  /** @type {string[]} */
  const urls = [];
  /** @type {import('../src/common/write.js').WriteFetch} */
  const send = async (url) => {
    urls.push(String(url));
    const body = pages[String(url)];
    if (body === undefined) return { status: 404, text: async () => '' };
    return { status: 200, text: async () => body };
  };
  return { urls, send };
}

/**
 * @param {{ owner: string, repo: string }} ref
 * @returns {Record<string, string>} Empty published and closed lists, which
 *   the page-load walk reads after the open ones.
 */
function doneLists(ref) {
  const base = `/${ref.owner}/${ref.repo}/security/advisories`;
  return {
    [`${base}?state=published`]: listHtml({ ...ref, state: 'published', ids: [] }),
    [`${base}?state=closed`]: listHtml({ ...ref, state: 'closed', ids: [] }),
  };
}

/**
 * Advance the fake clock by the requested duration.
 *
 * @param {number} ms
 * @returns {Promise<void>}
 */
async function advance(ms) {
  clockAt += ms;
}

/**
 * @param {string} html
 * @returns {Document}
 */
function pageOf(html) {
  return /** @type {Document} */ (
    /** @type {unknown} */ (
      parseHTML(`<!doctype html><html><body><div id="repo-content-turbo-frame">${html}</div></body></html>`)
        .document
    )
  );
}

test('a row no advisory read backs says so, whenever its markup was seen', async () => {
  const owner = 'observed-crawl';
  const repo = 'repo';
  const ghsaId = 'GHSA-aaaa-aaaa-aaaa';
  const base = `/${owner}/${repo}/security/advisories`;
  const seenAt = Date.parse('2026-08-24T09:00:00Z');

  // The draft row is on the current page. The triage row was last seen
  // two days ago, even though later crawls rewrote its list record.
  const drawn = 'GHSA-bbbb-bbbb-bbbb';
  const doc = pageOf(listHtml({ owner, repo, state: 'draft', ids: [drawn] }));
  const storage = fakeStorage();
  await cache.putList(
    { owner, repo },
    {
      walks: {},
      rows: {
        [ghsaId]: {
          row: {
            ghsaId,
            owner,
            repo,
            href: `${base}/${ghsaId}`,
            title: `Title ${ghsaId}`,
            state: 'Triage',
            severity: null,
            severityLabel: null,
            severityClass: null,
            openedAt: '2026-08-01T00:00:00Z',
            reporter: 'prakleumas',
          },
          state: 'triage',
          seenAt,
        },
      },
    },
    { storage, at: AT }
  );
  cache.setStorage(storage);
  await table.render(doc);

  const rows = tableRows(doc);
  assert.ok(rows.length === 2, `rows on the page: ${rows.length}`);
  const observed = new Map(
    rows.map((row) => [row.getAttribute('data-bghsa-ghsa'), textOf(row, '.bghsa-list-observed')])
  );
  assert.ok(observed.get(ghsaId) === 'Not read', `the crawled row: ${observed.get(ghsaId)}`);
  assert.ok(observed.get(drawn) === 'Not read', `the row on the page: ${observed.get(drawn)}`);
});

test('a read supplies every value on the row it stamps', async () => {
  // The current list row and cached advisory disagree.
  // The displayed values must match the advisory observation time.
  const source = {
    row: {
      ghsaId: 'GHSA-aaaa-aaaa-aaaa',
      owner: 'observed-mix',
      repo: 'repo',
      href: '/observed-mix/repo/security/advisories/GHSA-aaaa-aaaa-aaaa',
      title: 'What the list row says',
      state: 'Triage',
      severity: 'low',
      severityLabel: 'Low',
      severityClass: 'Label--secondary',
      openedAt: '2026-08-01T00:00:00Z',
      reporter: 'prakleumas',
    },
    seenAt: AT,
  };
  const entry = {
    record: parseDetail.parseDetail(
      /** @type {Document} */ (
        /** @type {unknown} */ (
          parseHTML(
            detailHtml('GHSA-aaaa-aaaa-aaaa', 'Draft', 'Critical', 'Label--orange')
          ).document
        )
      )
    ),
    observedAt: OBSERVED,
    state: 'draft',
  };

  const row = await table.viewRow(source, entry, AT);

  assert.ok(row.observedAt === OBSERVED, `the row was stamped ${row.observedAt}`);
  assert.ok(row.state === 'Draft', `state: ${row.state}`);
  assert.ok(row.severity === 'critical', `severity: ${row.severity}`);
  assert.ok(row.severityLabel === 'Critical', `severity label: ${row.severityLabel}`);
  assert.ok(row.severityClass === 'Label--orange', `severity class: ${row.severityClass}`);
  assert.ok(row.title === 'What the list row says', `title: ${row.title}`);
});

test('a read that names no severity leaves the list row painting the chip', async () => {
  const source = {
    row: {
      ghsaId: 'GHSA-aaaa-aaaa-aaaa',
      owner: 'observed-mix',
      repo: 'repo',
      href: '/observed-mix/repo/security/advisories/GHSA-aaaa-aaaa-aaaa',
      title: 'What the list row says',
      state: 'Triage',
      severity: 'low',
      severityLabel: 'Low',
      severityClass: 'Label--secondary',
      openedAt: '2026-08-01T00:00:00Z',
      reporter: 'prakleumas',
    },
    seenAt: AT,
  };
  const row = await table.viewRow(source, entryOf(DRAFT_RECORD, 'draft'), AT);
  assert.ok(row.severityLabel === 'Low', `severity label: ${row.severityLabel}`);
  assert.ok(row.severityClass === 'Label--secondary', `severity class: ${row.severityClass}`);
});

test('a read lands in the row where it stands', async () => {
  const owner = 'crawl-place';
  const ghsaId = 'GHSA-aaaa-aaaa-aaaa';
  const doc = pageOf(listHtml({ owner, repo: 'repo', state: 'triage', ids: [ghsaId] }));
  const storage = fakeStorage();
  cache.setStorage(storage);
  const root = await table.render(doc);
  if (root === null) throw new Error('the page offered no anchor');

  assert.ok(chipLine(/** @type {Element} */ (tableRows(doc)[0])) === '', 'an unread row has chips');

  const detail = parseDetail.parseDetail(
    /** @type {Document} */ (/** @type {unknown} */ (parseHTML(detailHtml(ghsaId, 'Triage')).document))
  );
  const applied = await table.applyEntry(doc, ghsaId, {
    record: detail,
    observedAt: AT - 30 * MINUTE,
    state: 'triage',
  });

  assert.ok(applied, 'no row was replaced');
  assert.ok(doc.getElementById(table.ROOT_ID) === root, 'the whole table was rebuilt');
  const rows = tableRows(doc);
  assert.ok(rows.length === 1, `rows after the read: ${rows.length}`);
  const row = /** @type {Element} */ (rows[0]);
  assert.ok(
    chipLine(row) === 'Never reviewed[Label--secondary bghsa-tone-danger] |' +
      ' High, unconfirmed[Label--secondary bghsa-dim]',
    `chips after the read: ${chipLine(row)}`
  );
  const observed = textOf(row, '.bghsa-list-observed');
  assert.ok(observed === 'Observed 2026-08-26 11:30 UTC', `observed: ${observed}`);
});

test('a read for an advisory the table is not showing replaces nothing', async () => {
  const doc = pageOf(
    listHtml({ owner: 'crawl-absent', repo: 'repo', state: 'triage', ids: ['GHSA-aaaa-aaaa-aaaa'] })
  );
  cache.setStorage(fakeStorage());
  await table.render(doc);
  const applied = await table.applyEntry(doc, 'GHSA-zzzz-zzzz-zzzz', {
    record: { state: 'Triage' },
    observedAt: AT,
    state: 'triage',
  });
  assert.ok(!applied, 'a row was replaced for an advisory the table does not hold');
});

/**
 * @param {Document} doc
 * @returns {string | null} The refresh status text, or null.
 */
function progressText(doc) {
  const root = doc.getElementById(table.ROOT_ID);
  const chip = root?.querySelector('.bghsa-list-progress') ?? null;
  return chip === null ? null : (chip.textContent ?? '');
}

test('the header says what the refresh is doing and stops when it is done', async () => {
  const owner = 'crawl-progress';
  const repo = 'repo';
  const base = `/${owner}/${repo}/security/advisories`;
  const triage = 'GHSA-aaaa-aaaa-aaaa';
  const first = 'GHSA-bbbb-bbbb-bbbb';
  const second = 'GHSA-cccc-cccc-cccc';
  const doc = pageOf(listHtml({ owner, repo, state: 'triage', ids: [triage] }));
  const storage = fakeStorage();
  cache.setStorage(storage);
  const fetch = fakeFetch({
    [`${base}?state=draft`]: listHtml({ owner, repo, state: 'draft', ids: [first, second] }),
    ...doneLists({ owner, repo }),
    [`${base}/${triage}`]: detailHtml(triage, 'Triage'),
    [`${base}/${first}`]: detailHtml(first, 'Draft'),
    [`${base}/${second}`]: detailHtml(second, 'Draft'),
  });

  // Sample when requests start. Jitter can round to zero and skip the wait callback.
  /** @type {(string | null)[]} */
  const said = [];
  /** @type {import('../src/common/write.js').WriteFetch} */
  const send = async (url, init) => {
    said.push(progressText(doc));
    return fetch.send(url, init);
  };

  await table.render(doc);
  assert.strictEqual(progressText(doc), null, 'a table nothing is refreshing said it was');

  const summary = await table.refresh(doc, {
    storage,
    fetch: send,
    wait: advance,
    href: `https://github.com${base}?state=triage`,
  });
  assert.ok(summary !== null && summary.read.fetched === 3, 'the three advisories were not read');

  assert.deepStrictEqual(said, [
    table.WALKING_TEXT,
    'Loading open (3 left)...',
    'Loading open (2 left)...',
    'Loading open (1 left)...',
    table.WALKING_TEXT,
    table.WALKING_TEXT,
  ]);
  assert.strictEqual(progressText(doc), null, 'the header still said a refresh was running');

  const count = textOf(doc, `#${table.ROOT_ID} .bghsa-list-count`);
  assert.strictEqual(count, '3 advisories', `the header count: ${count}`);
});

test('a refresh that could not read everything stops saying it is running', async () => {
  const owner = 'crawl-progress-failed';
  const repo = 'repo';
  const base = `/${owner}/${repo}/security/advisories`;
  const read = 'GHSA-aaaa-aaaa-aaaa';
  const unread = 'GHSA-cccc-cccc-cccc';
  const doc = pageOf(listHtml({ owner, repo, state: 'triage', ids: [read] }));
  const storage = fakeStorage();
  cache.setStorage(storage);
  const fetch = fakeFetch({
    [`${base}?state=draft`]: listHtml({ owner, repo, state: 'draft', ids: [unread] }),
    [`${base}/${read}`]: detailHtml(read, 'Triage'),
  });

  await table.render(doc);
  const summary = await table.refresh(doc, {
    storage,
    fetch: fetch.send,
    wait: advance,
    href: `https://github.com${base}?state=triage`,
  });

  assert.ok(
    summary !== null && summary.read.failed.length === 1,
    'the missing page was read'
  );
  assert.strictEqual(progressText(doc), null, 'the header still said a refresh was running');
});

test('the chip the header carries is dimmed and says nothing with nothing left', () => {
  const doc = pageOf('<div id="advisories"></div>');
  const walking = table.progressChip(doc, { phase: 'walking', left: 0 });
  assert.ok(walking !== null, 'the walk said nothing');
  assert.strictEqual(
    walking.className,
    'Label Label--secondary bghsa-list-progress',
    `the chip carried ${walking.className}`
  );
  assert.strictEqual(walking.textContent, 'Loading...', 'the walk chip read otherwise');
  assert.strictEqual(
    table.progressChip(doc, { phase: 'reading', left: 0 }),
    null,
    'a pass with nothing left to read still said something'
  );
  assert.strictEqual(table.progressChip(doc, null), null, 'a document with no refresh said something');
});

test('a refresh walks every list and fills every open row in', async () => {
  const owner = 'crawl-union';
  const repo = 'repo';
  const base = `/${owner}/${repo}/security/advisories`;
  const triage = 'GHSA-aaaa-aaaa-aaaa';
  const draft = 'GHSA-bbbb-bbbb-bbbb';
  const published = 'GHSA-cccc-cccc-cccc';
  const doc = pageOf(listHtml({ owner, repo, state: 'triage', ids: [triage] }));
  const storage = fakeStorage();
  cache.setStorage(storage);
  // The published advisory is read after the open ones and gets no row.
  const fetch = fakeFetch({
    [`${base}?state=draft`]: listHtml({ owner, repo, state: 'draft', ids: [draft] }),
    ...doneLists({ owner, repo }),
    [`${base}?state=published`]: listHtml({ owner, repo, state: 'published', ids: [published] }),
    [`${base}/${triage}`]: detailHtml(triage, 'Triage'),
    [`${base}/${draft}`]: detailHtml(draft, 'Draft'),
    [`${base}/${published}`]: detailHtml(published, 'Published'),
  });

  const started = clockAt;
  try {
    await table.render(doc);
    assert.ok(tableRows(doc).length === 1, 'the first paint showed more than the page carried');

    const summary = await table.refresh(doc, {
      storage,
      fetch: fetch.send,
      wait: advance,
      href: `https://github.com${base}?state=triage`,
    });

    assert.deepStrictEqual(fetch.urls, [
      `${base}?state=draft`,
      `${base}/${triage}`,
      `${base}/${draft}`,
      `${base}?state=published`,
      `${base}?state=closed`,
      `${base}/${published}`,
    ]);
    assert.ok(summary !== null && summary.read.fetched === 2, 'both advisories were not read');

    const rows = tableRows(doc);
    assert.ok(rows.length === 2, `rows after the refresh: ${rows.length}`);
    const ids = rows.map((row) => row.getAttribute('data-bghsa-ghsa')).sort();
    assert.deepStrictEqual(ids, [triage, draft].sort());
    const chips = new Map(rows.map((row) => [row.getAttribute('data-bghsa-ghsa'), chipLine(row)]));
    assert.ok(
      chips.get(triage) === 'Never reviewed[Label--secondary bghsa-tone-danger] |' +
      ' High, unconfirmed[Label--secondary bghsa-dim]',
      `the triage row after the refresh: ${chips.get(triage)}`
    );
    assert.ok(
      chips.get(draft) ===
        'Blocked on us[Label--secondary bghsa-tone-danger] |' +
          ' No patch yet[Label--secondary bghsa-tone-danger] |' +
          ' High, unconfirmed[Label--secondary bghsa-dim]',
      `the draft row after the refresh: ${chips.get(draft)}`
    );
  } finally {
    clockAt = started;
  }
});

test('an advisory observed four minutes ago is not read again', async () => {
  const owner = 'crawl-fresh';
  const repo = 'repo';
  const base = `/${owner}/${repo}/security/advisories`;
  const fresh = 'GHSA-aaaa-aaaa-aaaa';
  const stale = 'GHSA-bbbb-bbbb-bbbb';
  const doc = pageOf(listHtml({ owner, repo, state: 'triage', ids: [fresh, stale] }));
  const storage = fakeStorage();
  cache.setStorage(storage);
  const started = clockAt;
  try {
    await cache.putAdvisory(
      { owner, repo, ghsaId: fresh },
      { state: 'Triage', comments: [], timeline: [] },
      { storage, at: clockAt - 4 * MINUTE }
    );
    await cache.putAdvisory(
      { owner, repo, ghsaId: stale },
      { state: 'Triage', comments: [], timeline: [] },
      { storage, at: clockAt - 6 * MINUTE }
    );
    const fetch = fakeFetch({
      [`${base}?state=draft`]: listHtml({ owner, repo, state: 'draft', ids: [] }),
      ...doneLists({ owner, repo }),
      [`${base}/${stale}`]: detailHtml(stale, 'Triage'),
    });

    const summary = await table.refresh(doc, {
      storage,
      fetch: fetch.send,
      wait: advance,
      href: `${base}?state=triage`,
    });

    assert.deepStrictEqual(fetch.urls, [
      `${base}?state=draft`,
      `${base}/${stale}`,
      `${base}?state=published`,
      `${base}?state=closed`,
    ]);
    assert.ok(summary !== null && summary.read.skipped === 1, 'the fresh advisory was not skipped');
  } finally {
    clockAt = started;
  }
});

/**
 * Wait for the observer, render loop, or refresh to reach the expected state.
 *
 * @param {string} what The expected action, for the failure message.
 * @param {() => boolean} done
 * @returns {Promise<void>}
 */
async function until(what, done) {
  for (let round = 0; round < 400; round += 1) {
    if (done()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`the surface never ${what}`);
}

/** @returns {Promise<void>} Waits through 20 event-loop turns of at least 5 ms. */
async function quiet() {
  for (let round = 0; round < 20; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('a soft navigation to another repository crawls that repository', async () => {
  const alpha = { owner: 'soft-nav-alpha', repo: 'repo' };
  const beta = { owner: 'soft-nav-beta', repo: 'repo' };
  const alphaBase = `/${alpha.owner}/${alpha.repo}/security/advisories`;
  const betaBase = `/${beta.owner}/${beta.repo}/security/advisories`;
  const alphaId = 'GHSA-aaaa-aaaa-aaaa';
  const betaId = 'GHSA-cccc-cccc-cccc';
  const alphaList = listHtml({ ...alpha, state: 'triage', ids: [alphaId] });
  const betaList = listHtml({ ...beta, state: 'triage', ids: [betaId] });

  /** @type {Record<string, string>} */
  const pages = {
    [`${alphaBase}?state=triage`]: alphaList,
    [`${alphaBase}?state=draft`]: listHtml({ ...alpha, state: 'draft', ids: [] }),
    ...doneLists(alpha),
    [`${alphaBase}/${alphaId}`]: detailHtml(alphaId, 'Triage'),
    [`${betaBase}?state=triage`]: betaList,
    [`${betaBase}?state=draft`]: listHtml({ ...beta, state: 'draft', ids: [] }),
    ...doneLists(beta),
    [`${betaBase}/${betaId}`]: detailHtml(betaId, 'Triage'),
  };
  /** @type {string[]} */
  const urls = [];
  /** @type {() => void} */
  let release = () => {};
  const holding = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  /** @type {import('../src/common/write.js').WriteFetch} */
  const send = async (url) => {
    const asked = String(url);
    urls.push(asked);
    if (asked === `${alphaBase}/${alphaId}`) await holding;
    const body = pages[asked];
    if (body === undefined) return { status: 404, text: async () => '' };
    return { status: 200, text: async () => body };
  };

  const doc = pageOf(alphaList);
  const storage = fakeStorage();
  cache.setStorage(storage);
  const started = clockAt;
  /** @type {MutationObserver | null} */
  let observer = null;
  try {
    const pass = table.passFor(doc, { storage, fetch: send, wait: advance });
    observer = table.observe(doc, pass);
    assert.ok(observer !== null, 'the document offered nothing to watch');
    await pass();
    await until('crawled the repository it opened on', () => urls.length === 3);
    assert.deepStrictEqual(urls, [
      `${alphaBase}?state=triage`,
      `${alphaBase}?state=draft`,
      `${alphaBase}/${alphaId}`,
    ]);

    one(doc, '#repo-content-turbo-frame').innerHTML = betaList;

    await until('crawled the repository it navigated to', () => urls.length === 8);
    assert.deepStrictEqual(urls.slice(3), [
      `${betaBase}?state=triage`,
      `${betaBase}?state=draft`,
      `${betaBase}/${betaId}`,
      `${betaBase}?state=published`,
      `${betaBase}?state=closed`,
    ]);

    release();
    await until('filled the row it read', () => {
      const drawn = tableRows(doc);
      return drawn.length === 1 && chipLine(/** @type {Element} */ (drawn[0])) !== '';
    });
    await quiet();
    const rows = tableRows(doc);
    assert.deepStrictEqual(
      rows.map((row) => row.getAttribute('data-bghsa-ghsa')),
      [betaId],
      'the table held an advisory from the repository the page left'
    );
    const chips = chipLine(/** @type {Element} */ (rows[0]));
    assert.ok(chips === 'Never reviewed[Label--secondary bghsa-tone-danger] |' +
      ' High, unconfirmed[Label--secondary bghsa-dim]', `chips: ${chips}`);
  } finally {
    release();
    observer?.disconnect();
    clockAt = started;
  }
});

test('a list page reached again rereads stale advisories and walks no finished list', async () => {
  const ref = { owner: 'soft-nav-back', repo: 'repo' };
  const base = `/${ref.owner}/${ref.repo}/security/advisories`;
  const ghsaId = 'GHSA-aaaa-aaaa-aaaa';
  const second = `${base}?state=triage&page=2`;
  const list = listHtml({ ...ref, state: 'triage', ids: [ghsaId], next: second });
  // Page two returns an error. An incomplete crawl makes a repeated refresh observable.
  const walked = [
    `${base}?state=triage`,
    second,
    `${base}?state=draft`,
    `${base}/${ghsaId}`,
    `${base}?state=published`,
    `${base}?state=closed`,
  ];

  const doc = pageOf(list);
  const storage = fakeStorage();
  cache.setStorage(storage);
  const fetch = fakeFetch({
    [`${base}?state=triage`]: list,
    [`${base}?state=draft`]: listHtml({ ...ref, state: 'draft', ids: [] }),
    ...doneLists(ref),
    [`${base}/${ghsaId}`]: detailHtml(ghsaId, 'Triage'),
  });

  const started = clockAt;
  /** @type {MutationObserver | null} */
  let observer = null;
  try {
    const pass = table.passFor(doc, { storage, fetch: fetch.send, wait: advance });
    observer = table.observe(doc, pass);
    await pass();
    await until('crawled the repository it opened on', () => fetch.urls.length === 6);
    assert.deepStrictEqual(fetch.urls, walked);

    const frame = one(doc, '#repo-content-turbo-frame');
    for (const round of [1, 2]) {
      frame.innerHTML = '<div id="show_dialog"></div>';
      await until(`took the table away, round ${round}`, () => {
        return doc.getElementById(table.ROOT_ID) === null;
      });
      frame.innerHTML = list;
      await until(`put the table back, round ${round}`, () => {
        return doc.getElementById(table.ROOT_ID) !== null;
      });
      await quiet();
      assert.deepStrictEqual(
        fetch.urls,
        walked,
        `coming back inside the threshold spent a request, round ${round}`
      );
    }

    clockAt += 6 * MINUTE;
    frame.innerHTML = '<div id="show_dialog"></div>';
    await until('took the table away again', () => doc.getElementById(table.ROOT_ID) === null);
    frame.innerHTML = list;

    await until('refreshed the repository again', () => fetch.urls.length === 8);
    await quiet();
    assert.deepStrictEqual(
      fetch.urls.slice(6),
      [second, `${base}/${ghsaId}`],
      'the refresh walked a finished list again or skipped the stale advisory'
    );
  } finally {
    observer?.disconnect();
    clockAt = started;
  }
});

test('a pass stops when the page it is reading for goes to another repository', async () => {
  const alpha = { owner: 'stop-alpha', repo: 'repo' };
  const beta = { owner: 'stop-beta', repo: 'repo' };
  const alphaBase = `/${alpha.owner}/${alpha.repo}/security/advisories`;
  const betaBase = `/${beta.owner}/${beta.repo}/security/advisories`;
  const first = 'GHSA-aaaa-aaaa-aaaa';
  const second = 'GHSA-bbbb-bbbb-bbbb';
  const betaId = 'GHSA-cccc-cccc-cccc';
  const alphaList = listHtml({ ...alpha, state: 'triage', ids: [first, second] });
  const betaList = listHtml({ ...beta, state: 'triage', ids: [betaId] });

  /** @type {Record<string, string>} */
  const pages = {
    [`${alphaBase}?state=triage`]: alphaList,
    [`${alphaBase}?state=draft`]: listHtml({ ...alpha, state: 'draft', ids: [] }),
    ...doneLists(alpha),
    [`${alphaBase}/${first}`]: detailHtml(first, 'Triage'),
    [`${alphaBase}/${second}`]: detailHtml(second, 'Triage'),
    [`${betaBase}?state=triage`]: betaList,
    [`${betaBase}?state=draft`]: listHtml({ ...beta, state: 'draft', ids: [] }),
    ...doneLists(beta),
    [`${betaBase}/${betaId}`]: detailHtml(betaId, 'Triage'),
  };
  /** @type {string[]} */
  const urls = [];
  /** @type {() => void} */
  let release = () => {};
  const holding = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  /** @type {import('../src/common/write.js').WriteFetch} */
  const send = async (url) => {
    const asked = String(url);
    urls.push(asked);
    if (asked === `${alphaBase}/${first}`) await holding;
    const body = pages[asked];
    if (body === undefined) return { status: 404, text: async () => '' };
    return { status: 200, text: async () => body };
  };

  const doc = pageOf(alphaList);
  const storage = fakeStorage();
  cache.setStorage(storage);
  const started = clockAt;
  /** @type {MutationObserver | null} */
  let observer = null;
  try {
    const pass = table.passFor(doc, { storage, fetch: send, wait: advance });
    observer = table.observe(doc, pass);
    await pass();
    await until('asked for the first advisory', () => urls.length === 3);

    one(doc, '#repo-content-turbo-frame').innerHTML = betaList;
    await until('crawled the repository it navigated to', () => urls.length === 8);

    release();
    await quiet();
    assert.deepStrictEqual(
      urls.filter((asked) => asked.startsWith(alphaBase)),
      [`${alphaBase}?state=triage`, `${alphaBase}?state=draft`, `${alphaBase}/${first}`],
      'the repository the page left went on spending requests'
    );
    assert.deepStrictEqual(
      urls.filter((asked) => asked.startsWith(betaBase)),
      [
        `${betaBase}?state=triage`,
        `${betaBase}?state=draft`,
        `${betaBase}/${betaId}`,
        `${betaBase}?state=published`,
        `${betaBase}?state=closed`,
      ],
      'the repository the page went to was not read through'
    );
    const progress = await cache.getProgress(alpha, { storage, at: clockAt });
    const held = fetchQueue.progressFrom(progress);
    assert.deepStrictEqual(held === null ? null : held.pending, [second]);
    assert.deepStrictEqual(held === null ? null : held.done, [first]);
  } finally {
    release();
    observer?.disconnect();
    clockAt = started;
  }
});

test('a page left and come straight back to takes its pass back', async () => {
  const ref = { owner: 'stop-and-back', repo: 'repo' };
  const base = `/${ref.owner}/${ref.repo}/security/advisories`;
  const first = 'GHSA-aaaa-aaaa-aaaa';
  const second = 'GHSA-bbbb-bbbb-bbbb';
  const page2 = `${base}?state=triage&page=2`;
  const list = listHtml({ ...ref, state: 'triage', ids: [first, second], next: page2 });
  // The interrupted refresh leaves a pending crawl page, an unread advisory,
  // and the published and closed lists unwalked.
  const walked = [`${base}?state=triage`, page2, `${base}?state=draft`];

  /** @type {Record<string, string>} */
  const pages = {
    [`${base}?state=triage`]: list,
    [`${base}?state=draft`]: listHtml({ ...ref, state: 'draft', ids: [] }),
    ...doneLists(ref),
    [`${base}/${first}`]: detailHtml(first, 'Triage'),
    [`${base}/${second}`]: detailHtml(second, 'Triage'),
  };
  /** @type {string[]} */
  const urls = [];
  /** @type {() => void} */
  let release = () => {};
  const holding = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  /** @type {import('../src/common/write.js').WriteFetch} */
  const send = async (url) => {
    const asked = String(url);
    urls.push(asked);
    if (asked === `${base}/${first}`) await holding;
    const body = pages[asked];
    if (body === undefined) return { status: 404, text: async () => '' };
    return { status: 200, text: async () => body };
  };

  const doc = pageOf(list);
  const storage = fakeStorage();
  cache.setStorage(storage);
  const started = clockAt;
  /** @type {MutationObserver | null} */
  let observer = null;
  try {
    const pass = table.passFor(doc, { storage, fetch: send, wait: advance });
    observer = table.observe(doc, pass);
    await pass();
    await until('asked for the first advisory', () => urls.length === 4);

    const frame = one(doc, '#repo-content-turbo-frame');
    frame.innerHTML = '<div id="show_dialog"></div>';
    assert.ok(doc.getElementById(table.ROOT_ID) === null, 'the table went with the frame');
    await quiet();
    release();
    await quiet();
    assert.deepStrictEqual(
      urls,
      [...walked, `${base}/${first}`],
      'the pass went on reading a repository the page had left'
    );

    frame.innerHTML = list;
    await until('read the advisory the pass had left', () => urls.length === 8);
    await quiet();
    assert.deepStrictEqual(
      urls.slice(4),
      [page2, `${base}/${second}`, `${base}?state=published`, `${base}?state=closed`],
      'coming back read something other than what was left'
    );

    await until('filled both rows', () => {
      const drawn = tableRows(doc);
      return drawn.length === 2 && drawn.every((row) => chipLine(row) !== '');
    });
  } finally {
    release();
    observer?.disconnect();
    clockAt = started;
  }
});


/**
 * Put the page at a path and allow its repository, then run the test.
 *
 * @param {{ owner: string, repo: string }} ref
 * @param {() => Promise<void>} run
 * @returns {Promise<void>}
 */
async function allowing(ref, run) {
  const location = globalThis.location;
  allowlist.setStorage({
    get: async () => ({
      [allowlist.STORAGE_KEY]: ['git-utensils/spoon-knife', `${ref.owner}/${ref.repo}`],
    }),
    set: async () => {},
  });
  await allowlist.load();
  try {
    await run();
  } finally {
    globalThis.location = location;
    allowlist.setStorage({
      get: async () => ({ [allowlist.STORAGE_KEY]: ['git-utensils/spoon-knife'] }),
      set: async () => {},
    });
    await allowlist.load();
  }
}

/**
 * @param {string} pathname
 * @returns {void}
 */
function goTo(pathname) {
  globalThis.location = /** @type {Location} */ (/** @type {unknown} */ ({ pathname }));
}

test('moving between the list and an advisory keeps the page load', async () => {
  const ref = { owner: 'page-load-detail', repo: 'repo' };
  const base = `/${ref.owner}/${ref.repo}/security/advisories`;
  const ghsaId = 'GHSA-aaaa-aaaa-aaaa';
  const list = listHtml({ ...ref, state: 'triage', ids: [ghsaId] });
  const fetch = fakeFetch({
    [`${base}?state=triage`]: list,
    [`${base}?state=draft`]: listHtml({ ...ref, state: 'draft', ids: [] }),
    ...doneLists(ref),
    [`${base}/${ghsaId}`]: detailHtml(ghsaId, 'Triage'),
  });
  const lists = () => fetch.urls.filter((url) => url.includes('?state='));

  await allowing(ref, async () => {
    const doc = pageOf(list);
    const storage = fakeStorage();
    cache.setStorage(storage);
    const started = clockAt;
    /** @type {MutationObserver | null} */
    let observer = null;
    try {
      goTo(base);
      const pass = table.passFor(doc, { storage, fetch: fetch.send, wait: advance });
      observer = table.observe(doc, pass);
      await pass();
      await until('read the advisory', () => fetch.urls.includes(`${base}/${ghsaId}`));
      await quiet();
      const walked = lists();
      assert.strictEqual(walked.length, 4, `the page load walked ${JSON.stringify(walked)}`);

      const frame = one(doc, '#repo-content-turbo-frame');
      goTo(`${base}/${ghsaId}`);
      frame.innerHTML = '<div id="show_dialog"></div>';
      await until('took the table away', () => doc.getElementById(table.ROOT_ID) === null);
      await quiet();
      // The clock moves past the refresh interval. Coming back rereads the advisory.
      clockAt += 6 * MINUTE;
      goTo(base);
      frame.innerHTML = list;
      await until('reread the advisory', () => fetch.urls.length === walked.length + 2);
      await quiet();
      assert.deepStrictEqual(lists(), walked, 'coming back from an advisory walked a list again');
    } finally {
      observer?.disconnect();
      clockAt = started;
    }
  });
});

test('coming back to the list from another page walks every list again', async () => {
  const ref = { owner: 'page-load-away', repo: 'repo' };
  const base = `/${ref.owner}/${ref.repo}/security/advisories`;
  const ghsaId = 'GHSA-aaaa-aaaa-aaaa';
  const list = listHtml({ ...ref, state: 'triage', ids: [ghsaId] });
  const fetch = fakeFetch({
    [`${base}?state=triage`]: list,
    [`${base}?state=draft`]: listHtml({ ...ref, state: 'draft', ids: [] }),
    ...doneLists(ref),
    [`${base}/${ghsaId}`]: detailHtml(ghsaId, 'Triage'),
  });
  const lists = () => fetch.urls.filter((url) => url.includes('?state='));

  await allowing(ref, async () => {
    const doc = pageOf(list);
    const storage = fakeStorage();
    cache.setStorage(storage);
    const started = clockAt;
    /** @type {MutationObserver | null} */
    let observer = null;
    try {
      goTo(base);
      const pass = table.passFor(doc, { storage, fetch: fetch.send, wait: advance });
      observer = table.observe(doc, pass);
      await pass();
      await until('read the advisory', () => fetch.urls.includes(`${base}/${ghsaId}`));
      await quiet();
      const walked = lists();
      assert.strictEqual(walked.length, 4, `the page load walked ${JSON.stringify(walked)}`);

      const frame = one(doc, '#repo-content-turbo-frame');
      goTo(`/${ref.owner}/${ref.repo}/pulls`);
      frame.innerHTML = '<div id="pulls"></div>';
      await until('took the table away', () => doc.getElementById(table.ROOT_ID) === null);
      await quiet();
      // The clock stays inside the refresh interval. Only a new page load walks
      // the lists.
      clockAt += MINUTE;
      goTo(base);
      frame.innerHTML = list;
      await until('walked the lists again', () => lists().length === 2 * walked.length);
      await quiet();
      assert.deepStrictEqual(lists(), [...walked, ...walked]);
    } finally {
      observer?.disconnect();
      clockAt = started;
    }
  });
});

test('surfaces stopped and started again on one document walk every list again', async () => {
  const ref = { owner: 'page-load-restart', repo: 'repo' };
  const base = `/${ref.owner}/${ref.repo}/security/advisories`;
  const ghsaId = 'GHSA-aaaa-aaaa-aaaa';
  const list = listHtml({ ...ref, state: 'triage', ids: [ghsaId] });
  const fetch = fakeFetch({
    [`${base}?state=triage`]: list,
    [`${base}?state=draft`]: listHtml({ ...ref, state: 'draft', ids: [] }),
    ...doneLists(ref),
    [`${base}/${ghsaId}`]: detailHtml(ghsaId, 'Triage'),
  });
  const lists = () => fetch.urls.filter((url) => url.includes('?state='));

  await allowing(ref, async () => {
    const doc = pageOf(list);
    const storage = fakeStorage();
    cache.setStorage(storage);
    const started = clockAt;
    /** @type {MutationObserver | null} */
    let observer = null;
    try {
      goTo(base);
      const pass = table.passFor(doc, { storage, fetch: fetch.send, wait: advance });
      observer = table.observe(doc, pass);
      await pass();
      await until('read the advisory', () => fetch.urls.includes(`${base}/${ghsaId}`));
      await quiet();
      const walked = lists();
      assert.strictEqual(walked.length, 4, `the page load walked ${JSON.stringify(walked)}`);

      // Removing the repository from the allowlist stops the surfaces, and
      // adding it back starts them on the same document.
      observer?.disconnect();
      table.stop(doc);
      assert.strictEqual(doc.getElementById(table.ROOT_ID), null, 'the table stayed');
      // The clock stays inside the refresh interval. Only a new page load walks
      // the lists.
      clockAt += MINUTE;
      observer = table.observe(doc, pass);
      await pass();
      await until('walked the lists again', () => lists().length === 2 * walked.length);
      await quiet();
      assert.deepStrictEqual(lists(), [...walked, ...walked]);
    } finally {
      observer?.disconnect();
      clockAt = started;
    }
  });
});

test('a draw asked for during a draw resolves once the draw after it ends', async () => {
  const ref = { owner: 'render-again', repo: 'repo' };
  const base = `/${ref.owner}/${ref.repo}/security/advisories`;
  const ghsaId = 'GHSA-aaaa-aaaa-aaaa';
  const fetch = fakeFetch({
    [`${base}?state=draft`]: listHtml({ ...ref, state: 'draft', ids: [] }),
    ...doneLists(ref),
    [`${base}/${ghsaId}`]: detailHtml(ghsaId, 'Triage'),
  });
  const doc = pageOf(listHtml({ ...ref, state: 'triage', ids: [ghsaId] }));
  const storage = fakeStorage();
  cache.setStorage(storage);
  const options = { storage, fetch: fetch.send, wait: advance, href: `${base}?state=triage` };

  // The first draw reads the cache before the advisory is in it, then holds
  // until released.
  /** @type {() => void} */
  let release = () => {};
  /** @type {Promise<unknown> | null} */
  let holding = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  let read = false;
  const get = storage.get;
  storage.get = async (keys) => {
    const answer = await get(keys);
    if (holding !== null) {
      read = true;
      await holding;
    }
    return answer;
  };
  let draws = 0;
  const parsing = parseList.parseList;
  parseList.parseList = (page) => {
    if (page === doc) draws += 1;
    return parsing(page);
  };
  const started = clockAt;
  try {
    await allowing(ref, async () => {
      goTo(base);
      const pass = table.passFor(doc, options);
      const first = pass();
      await until('read the cache', () => read);

      const key = cache.advisoryKey({ ...ref, ghsaId });
      if (key === null) throw new Error(`no cache key for ${ghsaId}`);
      storage.entries[key] = entryOf(storedDetail(ghsaId, 'Triage'), 'triage');
      let drawn = false;
      const asked = Promise.all([pass(), pass()]).then(() => {
        drawn = true;
      });
      await quiet();
      assert.strictEqual(drawn, false, 'resolved while the first draw was held');

      holding = null;
      release();
      await asked;
      assert.strictEqual(
        textOf(one(doc, `#${table.ROOT_ID} li.bghsa-list-row`), '.bghsa-list-observed'),
        'Observed 2026-08-26 10:00 UTC',
        'the row when the later asks resolve'
      );
      assert.strictEqual(draws, 2, 'draws for three asks');
      await first;
      await table.refresh(doc, options);
    });
  } finally {
    parseList.parseList = parsing;
    storage.get = get;
    clockAt = started;
  }
});

test('a caller that starts during a walk joins it', async () => {
  const ref = { owner: 'walk-join', repo: 'repo' };
  const base = `/${ref.owner}/${ref.repo}/security/advisories`;
  const ghsaId = 'GHSA-aaaa-aaaa-aaaa';
  const draft = `${base}?state=draft`;
  const list = listHtml({ ...ref, state: 'triage', ids: [ghsaId] });
  /** @type {Record<string, string>} */
  const pages = {
    [draft]: listHtml({ ...ref, state: 'draft', ids: [] }),
    ...doneLists(ref),
    [`${base}/${ghsaId}`]: detailHtml(ghsaId, 'Triage'),
  };
  /** @type {string[]} */
  const urls = [];
  /** @type {() => void} */
  let release = () => {};
  const holding = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  /** @type {import('../src/common/write.js').WriteFetch} */
  const send = async (url) => {
    const asked = String(url);
    urls.push(asked);
    if (asked === draft) await holding;
    const body = pages[asked];
    if (body === undefined) return { status: 404, text: async () => '' };
    return { status: 200, text: async () => body };
  };

  const doc = pageOf(list);
  const storage = fakeStorage();
  cache.setStorage(storage);
  const options = { storage, fetch: send, wait: advance, href: `${base}?state=triage` };
  const started = clockAt;
  try {
    await table.render(doc);
    const refreshing = table.refresh(doc, options);
    await until('asked for the draft list', () => urls.includes(draft));

    const parsed = table.pageOf(doc);
    if (parsed === null) throw new Error('the page did not read as a list');
    /** @type {string[]} */
    const seen = [];
    const joined = table.walk(doc, parsed, options, {
      onPage: (walked) => {
        seen.push(Object.keys(walked.walks).filter((state) => walked.walks[state]?.complete).join());
      },
    });
    release();
    const result = await joined;
    await refreshing;

    assert.deepStrictEqual(
      urls.filter((url) => url.includes('?state=')),
      [draft, `${base}?state=published`, `${base}?state=closed`],
      'the second caller walked the lists again'
    );
    // The second caller is handed the lists as the walk holds them on
    // joining, then each list page after.
    assert.deepStrictEqual(
      seen,
      ['triage', 'triage,draft', 'triage,draft,published', 'triage,draft,published,closed'],
      'the second caller missed the lists on joining or a page after'
    );
    assert.ok(result.complete, 'the joined walk was not reported complete');
  } finally {
    release();
    clockAt = started;
  }
});

test('a walk the page left is not joined when the page comes back', async () => {
  const ref = { owner: 'walk-stopped', repo: 'repo' };
  const base = `/${ref.owner}/${ref.repo}/security/advisories`;
  const ghsaId = 'GHSA-aaaa-aaaa-aaaa';
  const draft = `${base}?state=draft`;
  const list = listHtml({ ...ref, state: 'triage', ids: [ghsaId] });
  const fetch = fakeFetch({
    [draft]: listHtml({ ...ref, state: 'draft', ids: [] }),
    ...doneLists(ref),
    [`${base}/${ghsaId}`]: detailHtml(ghsaId, 'Triage'),
  });
  // Hold the wait before the published list so the page leaves before it is asked for.
  let armed = false;
  let holding = false;
  /** @type {() => void} */
  let resume = () => {};
  /**
   * @param {number} ms
   * @returns {Promise<void>}
   */
  const wait = async (ms) => {
    if (armed) {
      armed = false;
      await new Promise((resolve) => {
        resume = () => resolve(undefined);
        holding = true;
      });
    }
    clockAt += ms;
  };
  /** @type {import('../src/common/write.js').WriteFetch} */
  const send = async (url, init) => {
    if (String(url) === draft) armed = true;
    return fetch.send(url, init);
  };

  const doc = pageOf(list);
  const storage = fakeStorage();
  cache.setStorage(storage);
  const options = { storage, fetch: send, wait, href: `${base}?state=triage` };
  const started = clockAt;
  try {
    await table.render(doc);
    const refreshing = table.refresh(doc, options);
    await until('held the wait before the published list', () => holding);

    const frame = one(doc, '#repo-content-turbo-frame');
    frame.innerHTML = '<div id="show_dialog"></div>';
    await table.render(doc);
    table.ensureRefresh(doc, options);
    frame.innerHTML = list;
    await table.render(doc);

    const parsed = table.pageOf(doc);
    if (parsed === null) throw new Error('the page did not read as a list');
    const again = table.walk(doc, parsed, options);
    const loading = table.queueFor(ref, options).queue.load();
    resume();
    const result = await again;
    await loading;
    await refreshing;

    assert.ok(result.complete, 'coming back took the result of the walk the page left');
    assert.deepStrictEqual(
      fetch.urls.filter((url) => url.includes('?state=')),
      [draft, `${base}?state=published`, `${base}?state=closed`]
    );
  } finally {
    resume();
    clockAt = started;
  }
});

test('a failed refresh goes unhandled only when nothing joined it, diagnostics on or off', async () => {
  const env = process.env['BGHSA_DIAG'];
  const info = console.info;
  /** @type {unknown[]} */
  const unhandled = [];
  /** @type {(reason: unknown) => void} */
  const onRejection = (reason) => {
    unhandled.push(reason);
  };
  // The runner fails a test on any unhandled rejection; this test counts them.
  const runner = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', onRejection);
  console.info = () => {};
  try {
    for (const diagnostics of [false, true]) {
      for (const joined of [false, true]) {
        if (diagnostics) process.env['BGHSA_DIAG'] = '1';
        else delete process.env['BGHSA_DIAG'];
        const ref = { owner: `refresh-rejects-${diagnostics}-${joined}`, repo: 'repo' };
        const base = `/${ref.owner}/${ref.repo}/security/advisories`;
        const doc = pageOf(listHtml({ ...ref, state: 'triage', ids: ['GHSA-aaaa-aaaa-aaaa'] }));
        const storage = fakeStorage();
        cache.setStorage(storage);
        const broken = new Error('the clock broke');
        let asked = 0;
        // The throttle check reads the clock once; the refresh's first read rejects.
        const now = () => {
          asked += 1;
          if (asked > 1) throw broken;
          return AT;
        };
        const options = { storage, now, href: `https://github.com${base}?state=triage` };
        await allowing(ref, async () => {
          assert.ok((await table.render(doc)) !== null, 'the list was not drawn');
          unhandled.length = 0;
          table.ensureRefresh(doc, options);
          if (joined) await assert.rejects(table.refresh(doc, options), broken);
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
        assert.deepStrictEqual(
          unhandled,
          joined ? [] : [broken],
          `diagnostics ${diagnostics ? 'on' : 'off'}, ${joined ? 'joined' : 'not joined'}`
        );
      }
    }
  } finally {
    process.removeListener('unhandledRejection', onRejection);
    for (const listener of runner) process.on('unhandledRejection', listener);
    console.info = info;
    if (env === undefined) delete process.env['BGHSA_DIAG'];
    else process.env['BGHSA_DIAG'] = env;
  }
});

test('a walk starts only after the walk of the same lists before it settles', async () => {
  const ref = { owner: 'walk-serial', repo: 'repo' };
  const base = `/${ref.owner}/${ref.repo}/security/advisories`;
  const ghsaId = 'GHSA-aaaa-aaaa-aaaa';
  const draft = `${base}?state=draft`;
  const list = listHtml({ ...ref, state: 'triage', ids: [ghsaId] });
  const fetch = fakeFetch({
    [draft]: listHtml({ ...ref, state: 'draft', ids: [] }),
    ...doneLists(ref),
    [`${base}/${ghsaId}`]: detailHtml(ghsaId, 'Triage'),
  });
  /** @type {() => void} */
  let release = () => {};
  const holding = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  let asked = false;
  // The draft list is in flight when the page leaves. The stop does not end the walk.
  /** @type {import('../src/common/write.js').WriteFetch} */
  const send = async (url, init) => {
    if (String(url) === draft) {
      asked = true;
      await holding;
    }
    return fetch.send(url, init);
  };

  const doc = pageOf(list);
  const storage = fakeStorage();
  cache.setStorage(storage);
  const options = { storage, fetch: send, wait: advance, href: `${base}?state=triage` };
  const started = clockAt;
  try {
    await table.render(doc);
    const refreshing = table.refresh(doc, options);
    await until('asked for the draft list', () => asked);

    const frame = one(doc, '#repo-content-turbo-frame');
    frame.innerHTML = '<div id="show_dialog"></div>';
    await table.render(doc);
    table.ensureRefresh(doc, options);
    frame.innerHTML = list;
    await table.render(doc);

    const parsed = table.pageOf(doc);
    if (parsed === null) throw new Error('the page did not read as a list');
    const loading = table.queueFor(ref, options).queue.load();
    const again = table.walk(doc, parsed, options);
    release();
    const result = await again;
    await loading;
    await refreshing;

    assert.ok(result.complete, 'the later walk did not finish');
    assert.deepStrictEqual(
      fetch.urls.filter((url) => url.includes('?state=')),
      [draft, `${base}?state=published`, `${base}?state=closed`],
      'two walks read the same lists at once'
    );
  } finally {
    release();
    clockAt = started;
  }
});

/**
 * Start a page load on the open table of a repository whose lists hold one
 * triage advisory, two draft ones, two published ones over two pages, and a
 * closed one, none of them read before. Each hook runs once, while the
 * request for its URL is out.
 *
 * @param {string} owner
 * @param {(held: { base: string, doc: Document, options: import('../src/list/table.js').RefreshOptions }) => Record<string, () => void>} hooksFor
 */
async function switching(owner, hooksFor) {
  const ref = { owner, repo: 'repo' };
  const base = `/${owner}/${ref.repo}/security/advisories`;
  const published2 = `${base}?state=published&page=2`;
  const fetch = fakeFetch({
    [`${base}?state=draft`]: listHtml({ ...ref, state: 'draft', ids: [DRAFT_B, DRAFT_C] }),
    [`${base}?state=published`]: listHtml({
      ...ref,
      state: 'published',
      ids: [PUBLISHED_P],
      next: published2,
    }),
    [published2]: listHtml({ ...ref, state: 'published', ids: [PUBLISHED_Q] }),
    [`${base}?state=closed`]: listHtml({ ...ref, state: 'closed', ids: [CLOSED_R] }),
    [`${base}/${TRIAGE_A}`]: detailHtml(TRIAGE_A, 'Triage'),
    [`${base}/${DRAFT_B}`]: detailHtml(DRAFT_B, 'Draft'),
    [`${base}/${DRAFT_C}`]: detailHtml(DRAFT_C, 'Draft'),
    [`${base}/${PUBLISHED_P}`]: detailHtml(PUBLISHED_P, 'Published'),
    [`${base}/${PUBLISHED_Q}`]: detailHtml(PUBLISHED_Q, 'Published'),
    [`${base}/${CLOSED_R}`]: detailHtml(CLOSED_R, 'Closed'),
  });
  const doc = pageOf(listHtml({ ...ref, state: 'triage', ids: [TRIAGE_A] }));
  const storage = fakeStorage();
  cache.setStorage(storage);
  /** @type {import('../src/list/table.js').RefreshOptions} */
  const options = {
    storage,
    wait: advance,
    href: `https://github.com${base}?state=triage`,
  };
  const hooks = hooksFor({ base, doc, options });
  options.fetch = async (url, init) => {
    const hook = hooks[String(url)];
    delete hooks[String(url)];
    hook?.();
    return fetch.send(url, init);
  };
  await table.render(doc);
  const summary = await table.refresh(doc, options);
  return { base, urls: fetch.urls, summary, published2 };
}

const TRIAGE_A = 'GHSA-aaaa-aaaa-aaaa';
const DRAFT_B = 'GHSA-bbbb-bbbb-bbbb';
const DRAFT_C = 'GHSA-cccc-cccc-cccc';
const PUBLISHED_P = 'GHSA-pppp-pppp-pppp';
const PUBLISHED_Q = 'GHSA-qqqq-qqqq-qqqq';
const CLOSED_R = 'GHSA-rrrr-rrrr-rrrr';

/**
 * Switch the document to a view mode, and join its walk the way the
 * completed view's collection does when it opens.
 *
 * @param {{ doc: Document, options: import('../src/list/table.js').RefreshOptions }} held
 * @param {string} mode
 * @param {string[]} [seen] Collects a mark for the lists the joining caller
 *   is handed on joining and for each list page it sees after, and one for
 *   each list page it hears failed.
 * @returns {void}
 */
function show(held, mode, seen) {
  table.setViewMode(held.doc, mode);
  if (mode !== 'done') return;
  const parsed = table.pageOf(held.doc);
  if (parsed === null) throw new Error('the page did not read as a list');
  void table.walk(
    held.doc,
    parsed,
    held.options,
    { onPage: () => seen?.push('page'), onFailure: () => seen?.push('failure') },
    'done'
  );
}

test('switching to the completed view mid-walk puts its work first, and switching back undoes it', async () => {
  const started = clockAt;
  try {
    /** @type {string[]} */
    const seen = [];
    const { base, urls, summary } = await switching('walk-switch', (held) => ({
      // The completed view opens while the first open advisory is read, and
      // the open table comes back while the first completed one is.
      [`${held.base}/${TRIAGE_A}`]: () => show(held, 'done', seen),
      [`${held.base}/${PUBLISHED_P}`]: () => show(held, table.VIEW_TABLE),
    }));
    assert.deepStrictEqual(urls, [
      `${base}?state=draft`,
      `${base}/${TRIAGE_A}`,
      `${base}?state=published`,
      `${base}?state=published&page=2`,
      `${base}?state=closed`,
      `${base}/${PUBLISHED_P}`,
      `${base}/${DRAFT_B}`,
      `${base}/${DRAFT_C}`,
      `${base}/${PUBLISHED_Q}`,
      `${base}/${CLOSED_R}`,
    ]);
    assert.strictEqual(
      seen.length,
      4,
      'the joining caller was not handed the lists on joining and each list page after'
    );
    assert.ok(summary !== null && summary.read.remaining.length === 0, 'an open advisory was left');
  } finally {
    clockAt = started;
  }
});

test('a caller that joins part way through a list is handed the rows read so far', async () => {
  const started = clockAt;
  try {
    /** @type {string[]} */
    const handed = [];
    await switching('walk-part', (held) => ({
      // The caller joins while the published list's second page is out.
      [`${held.base}?state=published&page=2`]: () => {
        const parsed = table.pageOf(held.doc);
        if (parsed === null) throw new Error('the page did not read as a list');
        let joining = true;
        void table.walk(held.doc, parsed, held.options, {
          onPage: (list) => {
            if (!joining) return;
            handed.push(
              Object.keys(list.rows)
                .filter((ghsaId) => list.rows[ghsaId]?.state === 'published')
                .join()
            );
          },
        });
        joining = false;
      },
    }));
    assert.deepStrictEqual(handed, [PUBLISHED_P], 'the caller was not handed the first page on joining');
  } finally {
    clockAt = started;
  }
});

test('a list set aside for the view shown resumes at the page it stopped on', async () => {
  const started = clockAt;
  try {
    /** @type {string[]} */
    const seen = [];
    const { base, urls, summary } = await switching('walk-set-aside', (held) => ({
      [`${held.base}/${TRIAGE_A}`]: () => show(held, 'done', seen),
      // The open table comes back while the first published page is out, so
      // the open reads go ahead of the second page.
      [`${held.base}?state=published`]: () => show(held, table.VIEW_TABLE),
    }));
    assert.deepStrictEqual(urls, [
      `${base}?state=draft`,
      `${base}/${TRIAGE_A}`,
      `${base}?state=published`,
      `${base}/${DRAFT_B}`,
      `${base}/${DRAFT_C}`,
      `${base}?state=published&page=2`,
      `${base}?state=closed`,
      `${base}/${PUBLISHED_P}`,
      `${base}/${PUBLISHED_Q}`,
      `${base}/${CLOSED_R}`,
    ]);
    // The second published page was set aside unsent. It is not a failure.
    assert.ok(!seen.includes('failure'), `the joining caller heard a failure: ${seen}`);
    assert.strictEqual(summary?.crawled.failed, 0, 'the walk counted a list page as failed');
  } finally {
    clockAt = started;
  }
});

test('the statistics view shown mid-walk gets every list, then every advisory read', async () => {
  const started = clockAt;
  try {
    const { base, urls } = await switching('walk-statistics', (held) => ({
      [`${held.base}/${TRIAGE_A}`]: () => show(held, 'statistics'),
    }));
    assert.deepStrictEqual(urls, [
      `${base}?state=draft`,
      `${base}/${TRIAGE_A}`,
      `${base}?state=published`,
      `${base}?state=published&page=2`,
      `${base}?state=closed`,
      `${base}/${DRAFT_B}`,
      `${base}/${DRAFT_C}`,
      `${base}/${PUBLISHED_P}`,
      `${base}/${PUBLISHED_Q}`,
      `${base}/${CLOSED_R}`,
    ]);
  } finally {
    clockAt = started;
  }
});

const PUBLISHED_FRESH = 'GHSA-ssss-ssss-ssss';
const CLOSED_FRESH = 'GHSA-tttt-tttt-tttt';

/**
 * Load a page whose lists hold one triage advisory and one draft one, never
 * read, and two published and two closed ones, one of each read long enough
 * ago to be stale. Each hook runs once, while the request for its URL is out.
 *
 * @param {string} owner
 * @param {string} mode The view mode showing through the page load.
 * @param {(held: { base: string, doc: Document }) => Record<string, () => void>} [hooksFor]
 */
async function loadingCompleted(owner, mode, hooksFor = () => ({})) {
  const DAY = 24 * 60 * MINUTE;
  const ref = { owner, repo: 'repo' };
  const base = `/${owner}/${ref.repo}/security/advisories`;
  const fetch = fakeFetch({
    [`${base}?state=draft`]: listHtml({ ...ref, state: 'draft', ids: [DRAFT_B] }),
    [`${base}?state=published`]: listHtml({
      ...ref,
      state: 'published',
      ids: [PUBLISHED_FRESH, PUBLISHED_P],
    }),
    [`${base}?state=closed`]: listHtml({ ...ref, state: 'closed', ids: [CLOSED_FRESH, CLOSED_R] }),
    [`${base}/${TRIAGE_A}`]: detailHtml(TRIAGE_A, 'Triage'),
    [`${base}/${DRAFT_B}`]: detailHtml(DRAFT_B, 'Draft'),
    [`${base}/${PUBLISHED_P}`]: detailHtml(PUBLISHED_P, 'Published'),
    [`${base}/${PUBLISHED_FRESH}`]: detailHtml(PUBLISHED_FRESH, 'Published'),
    [`${base}/${CLOSED_R}`]: detailHtml(CLOSED_R, 'Closed'),
    [`${base}/${CLOSED_FRESH}`]: detailHtml(CLOSED_FRESH, 'Closed'),
  });
  const doc = pageOf(listHtml({ ...ref, state: 'triage', ids: [TRIAGE_A] }));
  const storage = fakeStorage();
  cache.setStorage(storage);
  // A published advisory is stale after 30 days and up to 5 more, and a
  // closed one after 7.
  for (const [ghsaId, state, days] of /** @type {const} */ ([
    [PUBLISHED_P, 'Published', 36],
    [PUBLISHED_FRESH, 'Published', 29],
    [CLOSED_R, 'Closed', 8],
    [CLOSED_FRESH, 'Closed', 6],
  ])) {
    await cache.putAdvisory({ ...ref, ghsaId }, storedDetail(ghsaId, state), {
      storage,
      at: clockAt - days * DAY,
    });
  }
  const hooks = hooksFor({ base, doc });
  await table.render(doc);
  table.setViewMode(doc, mode);
  const summary = await table.refresh(doc, {
    storage,
    fetch: async (url, init) => {
      const hook = hooks[String(url)];
      delete hooks[String(url)];
      hook?.();
      return fetch.send(url, init);
    },
    wait: advance,
    href: `https://github.com${base}?state=triage`,
  });
  return { base, doc, urls: fetch.urls, summary };
}

test('an open table page load reads the stale published and closed advisories after the open ones', async () => {
  const started = clockAt;
  try {
    const { base, doc, urls, summary } = await loadingCompleted(
      'walk-open-completed',
      table.VIEW_TABLE
    );
    assert.deepStrictEqual(urls, [
      `${base}?state=draft`,
      `${base}/${TRIAGE_A}`,
      `${base}/${DRAFT_B}`,
      `${base}?state=published`,
      `${base}?state=closed`,
      `${base}/${PUBLISHED_P}`,
      `${base}/${CLOSED_R}`,
    ]);
    assert.ok(summary !== null && summary.read.fetched === 2, 'the refresh did not report the two open reads');
    assert.deepStrictEqual(
      tableRows(doc)
        .map((row) => row.getAttribute('data-bghsa-ghsa'))
        .sort(),
      [TRIAGE_A, DRAFT_B],
      'the open table drew a row for a completed advisory'
    );
  } finally {
    clockAt = started;
  }
});

test("a page load showing GitHub's view reads the stale published and closed advisories as the open table does", async () => {
  const started = clockAt;
  try {
    const { base, urls } = await loadingCompleted('walk-native-completed', table.VIEW_NATIVE);
    assert.deepStrictEqual(urls, [
      `${base}?state=draft`,
      `${base}/${TRIAGE_A}`,
      `${base}/${DRAFT_B}`,
      `${base}?state=published`,
      `${base}?state=closed`,
      `${base}/${PUBLISHED_P}`,
      `${base}/${CLOSED_R}`,
    ]);
  } finally {
    clockAt = started;
  }
});

test('the progress chip counts the completed advisories the open table reads', async () => {
  const started = clockAt;
  try {
    /** @type {Record<string, string | null>} */
    const said = {};
    const { base, doc } = await loadingCompleted('walk-open-completed-chip', table.VIEW_TABLE, (held) => {
      /** @param {string} url @returns {[string, () => void]} */
      const sample = (url) => [url, () => (said[url] = progressText(held.doc))];
      return Object.fromEntries([
        sample(`${held.base}/${DRAFT_B}`),
        sample(`${held.base}/${PUBLISHED_P}`),
        sample(`${held.base}/${CLOSED_R}`),
      ]);
    });
    assert.deepStrictEqual(said, {
      [`${base}/${DRAFT_B}`]: 'Loading open (1 left)...',
      [`${base}/${PUBLISHED_P}`]: 'Loading completed (2 left)...',
      [`${base}/${CLOSED_R}`]: 'Loading completed (1 left)...',
    });
    assert.strictEqual(progressText(doc), null, 'the chip stayed after the refresh finished');
  } finally {
    clockAt = started;
  }
});

test('the surface puts the table on the document it is given', async () => {
  const ref = { owner: 'soft-nav-start', repo: 'repo' };
  const ghsaId = 'GHSA-aaaa-aaaa-aaaa';
  const doc = pageOf(listHtml({ ...ref, state: 'triage', ids: [ghsaId] }));
  const storage = fakeStorage();

  /**
   * @returns {import('../src/common/crawl.js').StateWalk} A walk that reached
   *   its last page during this page load.
   */
  const finished = () => ({
    next: null,
    started: true,
    complete: true,
    startedAt: clockAt,
    completedAt: clockAt,
    pages: 1,
    failures: 0,
    stalled: false,
    abandonedAt: 0,
  });
  await cache.putList(
    ref,
    {
      walks: {
        triage: finished(),
        draft: finished(),
        published: finished(),
        closed: finished(),
      },
      rows: {},
    },
    { storage, at: clockAt }
  );
  await cache.putAdvisory(
    { ...ref, ghsaId },
    { state: 'Triage', comments: [], timeline: [] },
    { storage, at: clockAt }
  );
  cache.setStorage(storage);

  /** @type {string[]} */
  const sent = [];
  const held = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: async (/** @type {unknown} */ url) => {
      sent.push(String(url));
      throw new Error('the surface sent a request');
    },
  });
  Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: doc });
  /** @type {MutationObserver | null} */
  let observer = null;
  try {
    observer = table.start();
    assert.ok(observer !== null, 'the surface watched nothing');
    await until('put the table on the page', () => doc.getElementById(table.ROOT_ID) !== null);
    await quiet();
    assert.deepStrictEqual(sent, [], 'a surface holding fresh data sent a request');
    assert.deepStrictEqual(
      tableRows(doc).map((row) => row.getAttribute('data-bghsa-ghsa')),
      [ghsaId]
    );
  } finally {
    table.stop(doc);
    // @ts-expect-error the global is put back the way it was found.
    delete globalThis.document;
    if (held === undefined) {
      // @ts-expect-error as above.
      delete globalThis.fetch;
    } else {
      Object.defineProperty(globalThis, 'fetch', held);
    }
  }
});

test('one repository has one refresh queue', () => {
  const first = table.queueFor({ owner: 'crawl-one', repo: 'repo' });
  const again = table.queueFor({ owner: 'crawl-one', repo: 'repo' });
  assert.ok(first === again, 'a second queue was made for one repository');
  // Repository names are case-insensitive. Both spellings must share one rate limit.
  const spelled = table.queueFor({ owner: 'Crawl-One', repo: 'Repo' });
  assert.ok(spelled === first, 'another spelling of one repository made a second queue');
  const other = table.queueFor({ owner: 'crawl-two', repo: 'repo' });
  assert.ok(other !== first, 'two repositories shared one queue');
});

/**
 * @param {string} ghsaId
 * @param {Partial<import('../src/list/table.js').TableRow>} [changes]
 * @returns {import('../src/list/table.js').TableRow} A row with default list values and the supplied overrides.
 */
function sortRow(ghsaId, changes = {}) {
  return { ...table.unreadRow(listRow(ghsaId, '2026-08-01T00:00:00Z'), AT), ...changes };
}

/**
 * @param {readonly import('../src/list/table.js').TableRow[]} rows
 * @param {string} sort
 * @param {Record<string, string>} [filters]
 * @returns {string} the identifiers the view shows, in the order it shows them.
 */
function viewOrder(rows, sort, filters = {}) {
  return table
    .applyView(rows, { sort, filters })
    .map((row) => row.ghsaId ?? '')
    .join(' ');
}

/**
 * Each case expects C, A, B from input A, B, C.
 * The selected sort key must override input and identifier order.
 *
 * @type {readonly { sort: string, what: string, rows: import('../src/list/table.js').TableRow[] }[]}
 */
const SORT_CASES = [
  {
    sort: 'waiting',
    what: 'longest waiting first, and a wait that went unread last',
    rows: [
      sortRow('A', { waitingSince: '2026-08-20T00:00:00Z' }),
      sortRow('B', { waitingSince: null }),
      sortRow('C', { waitingSince: '2026-06-01T00:00:00Z' }),
    ],
  },
  {
    sort: 'severity',
    what: 'every confirmed severity above every unconfirmed one',
    rows: [
      sortRow('A', { severity: 'critical', severityLabel: 'Critical' }),
      sortRow('B', {}),
      sortRow('C', { severity: 'low', severityLabel: 'Low', severityConfirmed: true }),
    ],
  },
];

test('every sort key orders by the value it names', () => {
  const covered = SORT_CASES.map((each) => each.sort).sort();
  const keys = table.SORTS.filter((each) => each.compare !== null)
    .map((each) => each.key)
    .sort();
  assert.deepStrictEqual(covered, keys, 'a sort with no case');

  for (const each of SORT_CASES) {
    const got = viewOrder(each.rows, each.sort);
    assert.ok(got === 'C A B', `${each.sort}, ${each.what}: ${got}`);
  }
});

test('a sort a maintainer picks leaves a ready draft where its own key puts it', () => {
  const rows = [
    sortRow('A', { state: 'Draft', ready: true, waitingSince: '2026-08-20T00:00:00Z' }),
    sortRow('B', {
      state: 'Draft',
      severity: 'critical',
      severityLabel: 'Critical',
      waitingSince: '2026-06-01T00:00:00Z',
    }),
  ];
  for (const each of table.SORTS.filter((sort) => sort.compare !== null)) {
    const got = viewOrder(rows, each.key);
    assert.ok(got === 'B A', `${each.key}: ${got}`);
  }
  const byDefault = viewOrder(rows, table.DEFAULT_SORT);
  assert.ok(byDefault === 'A B', `the default order: ${byDefault}`);
});

test('a filter and a sort the list no longer carries are gone', () => {
  const facets = table.FACETS.map((each) => each.key);
  const sorts = table.SORTS.map((each) => each.key);
  // REQUIREMENTS.md section 9 names seven filters and three sorts.
  assert.deepStrictEqual(facets, [
    'waiting',
    'severity',
    'owner',
    'state',
    'patch',
    'backports',
    'embargo',
  ]);
  assert.deepStrictEqual(sorts, [table.DEFAULT_SORT, 'severity', 'waiting']);

  assert.strictEqual(table.facetFor('cve'), null, 'the CVE facet is still here');
  const row = sortRow('A', { read: true, cve: 'CVE-2026-0001' });
  assert.strictEqual(
    table.applyView([row], { sort: table.DEFAULT_SORT, filters: { cve: 'Assigned' } }).length,
    1,
    'a filter over the cut CVE facet still holds the table'
  );

  const titled = [sortRow('A', { title: 'Zoe' }), sortRow('B', { title: 'Ada' })];
  assert.strictEqual(table.sortFor('title'), null, 'the title comparator is still here');
  assert.strictEqual(viewOrder(titled, 'title'), 'A B', 'a cut sort key still orders the table');
});

test('returning to the default order undoes a sort and a filter', () => {
  const rows = [
    sortRow('A', { read: true, triage: 'awaiting reporter', waitingSince: '2026-08-20T00:00:00Z' }),
    sortRow('B', {
      read: true,
      neverReviewed: true,
      triage: 'awaiting reporter',
      waitingSince: '2026-08-24T00:00:00Z',
    }),
    sortRow('C', { read: true, triage: 'evaluating', waitingSince: '2026-08-22T00:00:00Z' }),
  ];
  const picked = viewOrder(rows, 'waiting', { waiting: 'Blocked on us' });
  assert.ok(picked === 'C', `a sort and a filter together: ${picked}`);
  const back = table.applyView(rows, table.defaultViewState()).map((row) => row.ghsaId).join(' ');
  assert.ok(back === 'C B A', `the default order after picking another: ${back}`);
});

test('a filter on a value some rows do not have keeps only those that do', () => {
  const rows = [
    sortRow('A', { read: true, severity: 'high', severityLabel: 'High' }),
    sortRow('B', { read: true }),
    sortRow('C', { read: true, severity: 'low', severityLabel: 'Low' }),
  ];
  const high = viewOrder(rows, table.DEFAULT_SORT, { severity: 'High' });
  assert.ok(high === 'A', `the rows carrying a high severity: ${high}`);
  const none = viewOrder(rows, table.DEFAULT_SORT, { severity: table.NO_VALUE });
  assert.ok(none === 'B', `the rows a read left with no severity: ${none}`);
});

/**
 * @param {string} key
 * @returns {import('../src/list/table.js').Facet<import('../src/list/table.js').TableRow>}
 */
function facet(key) {
  const found = table.facetFor(key);
  if (found === null) throw new Error(`no facet named ${key}`);
  return found;
}

test('a filter offers the values the rows hold, in the order they belong in', () => {
  const rows = [
    sortRow('A', { read: true, severity: 'low', severityLabel: 'Low' }),
    sortRow('B', { read: true, severity: 'critical', severityLabel: 'Critical' }),
    sortRow('C', { read: true, severity: 'high', severityLabel: 'High' }),
    sortRow('D', { read: true, severity: 'moderate', severityLabel: 'Moderate' }),
  ];
  const offered = table.filterOptions(rows, facet('severity'), '').join(' ');
  assert.ok(
    offered === 'Critical High Moderate Low',
    `severity is offered by rank, not alphabetically: ${offered}`
  );

  const withNone = table.filterOptions([...rows, sortRow('E', { read: true })], facet('severity'), '');
  assert.ok(
    withNone.join(' ') === `Critical High Moderate Low ${table.NO_VALUE}`,
    `a read row holding no severity: ${withNone.join(' ')}`
  );

  const unread = table.filterOptions([...rows, sortRow('E')], facet('severity'), '');
  assert.ok(unread.join(' ') === 'Critical High Moderate Low', `an unread row: ${unread.join(' ')}`);

  const logins = [
    sortRow('A', { read: true, owners: ['zoe'] }),
    sortRow('B', { read: true, owners: ['ada'] }),
  ];
  const byName = table.filterOptions(logins, facet('owner'), '').join(' ');
  assert.ok(byName === 'ada zoe', `owners are offered alphabetically: ${byName}`);
});

test('a value a filter is holding to stays on offer after the last row carrying it leaves', () => {
  const rows = [sortRow('A', { read: true, owners: ['ada'] })];
  const offered = table.filterOptions(rows, facet('owner'), 'zoe').join(' ');
  assert.ok(offered === 'ada zoe', `the filtered value is still offered: ${offered}`);
});

/**
 * Repeat each combination of sort values under two different identifiers
 * to exercise identifier tie-breaking. IDs descend as rows are generated.
 *
 * @returns {import('../src/list/table.js').TableRow[]}
 */
function viewGrid() {
  const scores = [
    { severity: null, severityLabel: null, severityConfirmed: false },
    { severity: 'critical', severityLabel: 'Critical', severityConfirmed: false },
    { severity: 'low', severityLabel: 'Low', severityConfirmed: true },
  ];
  const waits = [null, '2026-01-01T00:00:00Z', '2026-08-01T00:00:00Z', '2020-06-01T00:00:00Z'];
  const states = ['Triage', 'Draft', null];
  const tiers = [
    { neverReviewed: true, newActivity: false, triage: null, embargoOverdue: false },
    { neverReviewed: false, newActivity: true, triage: null, embargoOverdue: false },
    { neverReviewed: false, newActivity: false, triage: 'evaluating', embargoOverdue: false },
    { neverReviewed: false, newActivity: false, triage: 'awaiting reporter', embargoOverdue: true },
  ];

  const size = 24;
  /** @type {import('../src/list/table.js').TableRow[]} */
  const rows = [];
  for (let i = 0; i < size; i += 1) {
    const at = /** @type {<T>(list: readonly T[]) => T} */ (
      (list) => /** @type {any} */ (list[i % list.length])
    );
    rows.push(
      sortRow(`GHSA-${String(size - i).padStart(4, '0')}`, {
        read: true,
        waitingSince: at(waits),
        state: at(states),
        ...at(scores),
        ...at(tiers),
      })
    );
  }
  return rows;
}

/**
 * @param {(a: import('../src/list/table.js').TableRow, b: import('../src/list/table.js').TableRow) => number} compare
 * @param {readonly import('../src/list/table.js').TableRow[]} rows
 * @param {string} what
 */
function isTotalOrder(compare, rows, what) {
  for (const a of rows) {
    assert.ok(compare(a, a) === 0, `${what}: ${a.ghsaId} against itself`);
    for (const b of rows) {
      const forward = Math.sign(compare(a, b));
      const back = Math.sign(compare(b, a));
      assert.ok(forward === -back, `${what}: ${a.ghsaId} and ${b.ghsaId} disagree on which comes first`);
      if (a !== b) assert.ok(forward !== 0, `${what}: ${a.ghsaId} and ${b.ghsaId} are distinct but tie`);
    }
  }
  for (const a of rows) {
    for (const b of rows) {
      if (compare(a, b) > 0) continue;
      for (const c of rows) {
        if (compare(b, c) > 0) continue;
        assert.ok(
          compare(a, c) <= 0,
          `${what}: ${a.ghsaId} before ${b.ghsaId} before ${c.ghsaId} does not carry through`
        );
      }
    }
  }
}

test('every sort is a total order over a grid of the values it branches on', () => {
  const rows = viewGrid();
  assert.ok(rows.length === 24, `grid size: ${rows.length}`);
  const held = new Set(rows.map((row) => row.ghsaId));
  assert.ok(held.size === rows.length, 'the grid holds one identifier twice');
  for (const each of table.SORTS) {
    const compare = table.sortFor(each.key);
    if (each.compare === null) {
      assert.ok(compare === null, 'the default order is a sort key among others');
      continue;
    }
    if (compare === null) throw new Error(`${each.key} runs no comparator`);
    isTotalOrder(compare, rows, each.key);
  }
});

test('a sort does not depend on the order the rows arrived in', () => {
  const rows = viewGrid();
  let seed = 12345;
  /** @returns {import('../src/list/table.js').TableRow[]} */
  const shuffle = () => {
    const shuffled = rows.slice();
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const j = seed % (i + 1);
      const swap = /** @type {import('../src/list/table.js').TableRow} */ (shuffled[i]);
      shuffled[i] = /** @type {import('../src/list/table.js').TableRow} */ (shuffled[j]);
      shuffled[j] = swap;
    }
    return shuffled;
  };

  for (const each of table.SORTS.map((sort) => sort.key)) {
    const wanted = viewOrder(rows, each);
    for (let round = 0; round < 5; round += 1) {
      const got = viewOrder(shuffle(), each);
      assert.ok(got === wanted, `${each}, shuffle ${round}, differs from the order of the grid`);
    }
    assert.ok(viewOrder(table.applyView(rows, { sort: each, filters: {} }), each) === wanted,
      `${each}: a second pass moved something`);
  }
});

test('a row whose identifier went unread sorts last under every sort', () => {
  // Both default and selected sorts must place missing identifiers last.
  const unread = sortRow('GHSA-aaaa-aaaa-aaaa', {
    ghsaId: null,
    waitingSince: '2026-08-01T00:00:00Z',
  });
  const known = sortRow('GHSA-aaaa-aaaa-aaaa', { waitingSince: '2026-08-01T00:00:00Z' });
  const waiting = table.applyView([unread, known], { sort: 'waiting', filters: {} });
  assert.ok(waiting[0] === known, 'the waiting sort put the unread identifier first');
  const byDefault = table.applyView([unread, known], table.defaultViewState());
  assert.ok(byDefault[0] === known, 'the default order put the unread identifier first');
});

test('sorting and filtering leave the rows the table holds alone', () => {
  const rows = [
    sortRow('B', { read: true, waitingSince: '2026-08-01T00:00:00Z' }),
    sortRow('A', { read: true, waitingSince: '2026-01-01T00:00:00Z' }),
  ];
  table.applyView(rows, { sort: 'waiting', filters: { owner: table.NO_VALUE } });
  assert.ok(rows[0]?.ghsaId === 'B', 'the array the table holds was reordered');
  assert.ok(rows.length === 2, 'the array the table holds lost a row');
});

/**
 * @param {import('../src/list/table.js').TableRow} row
 * @returns {string} The facet values as one line.
 */
function facetLine(row) {
  return table.FACETS.map((each) => `${each.key}=${each.valuesOf(row).join('+')}`).join(' ');
}

test('every filter reads the fixture the cache holds', async () => {
  const parsed = parseList.parseList(listPage('list-page-triage.html'));
  if (parsed === null) throw new Error('the fixture is not a list page');
  const source = parsed.rows[0];
  if (source === undefined) throw new Error('the fixture carries no row');

  const read = await table.viewRow({ row: source, seenAt: AT }, entryOf(TRIAGE_RECORD, 'triage'), AT);
  assert.ok(
    facetLine(read) ===
      'waiting=Blocked on the reporter severity=High owner=samuelkarp state=Triage' +
        ' patch= backports=Complete embargo=In force',
    `the facets of the cached triage read: ${facetLine(read)}`
  );

  const unread = table.unreadRow(source, AT);
  assert.ok(
    facetLine(unread) ===
      'waiting= severity=High owner= state=Triage patch= backports= embargo=',
    `the facets before a read: ${facetLine(unread)}`
  );
  for (const each of table.FACETS) {
    const held = each.valuesOf(read);
    const wanted = held[0] ?? table.NO_VALUE;
    assert.ok(
      table.matchesFilter(each, unread, wanted),
      `${each.key}: a filter on ${wanted} hides the row before it is read`
    );
  }
});

/**
 * @param {Partial<import('../src/list/table.js').TableRow>} changes
 * @returns {string} The row's Patch filter value.
 */
function patchValueOf(changes) {
  const facet = table.FACETS.find((each) => each.key === 'patch');
  if (facet === undefined) throw new Error('the table offers no patch facet');
  return facet.valuesOf(rowWith(changes)).join('+');
}

test('the patch filter reads a draft row and no other', () => {
  assert.strictEqual(patchValueOf({ read: true, state: 'Draft', patch: 'Patch in review' }), 'In review');
  assert.strictEqual(patchValueOf({ read: true, state: 'Draft', patch: 'No patch yet' }), 'No patch');

  assert.strictEqual(patchValueOf({ read: true, state: 'Draft', patch: 'Unknown' }), '');

  for (const state of ['Triage', 'Published', 'Closed', null]) {
    assert.strictEqual(
      patchValueOf({ read: true, state, patch: 'Patch in review' }),
      '',
      `a ${state} advisory with an open pull request filters under a chip it does not show`
    );
    assert.strictEqual(patchValueOf({ read: true, state, patch: 'No patch yet' }), '');
  }

  assert.strictEqual(patchValueOf({ state: 'Draft', patch: null }), '');
});

/**
 * @param {Element} control The `details` a control is built on.
 * @returns {Element[]} the items its menu offers, in the order it offers them.
 */
function itemNodes(control) {
  return Array.from(control.querySelectorAll(`[${table.VALUE_ATTRIBUTE}]`));
}

/**
 * @param {Element} control
 * @param {string} value The selected value.
 * @returns {void}
 */
function press(control, value) {
  for (const item of itemNodes(control)) {
    if ((item.getAttribute(table.VALUE_ATTRIBUTE) ?? '') !== value) continue;
    /** @type {HTMLElement} */ (/** @type {unknown} */ (item)).click();
    return;
  }
  const named = value === '' ? 'item that holds it to nothing' : value;
  throw new Error(`the control offers no ${named}`);
}

/**
 * @param {Document} doc
 * @param {string} facet
 * @returns {Element} the control holding the table to one value of that facet.
 */
function filterIn(doc, facet) {
  for (const control of doc.querySelectorAll(`#${table.ROOT_ID} [${table.FACET_ATTRIBUTE}]`)) {
    if (control.getAttribute(table.FACET_ATTRIBUTE) === facet) return control;
  }
  throw new Error(`the table offers no ${facet} filter`);
}

/**
 * @param {Element} control
 * @returns {string} The menu item labels as one line.
 */
function itemsOf(control) {
  return itemNodes(control)
    .map((item) => item.textContent ?? '')
    .join(' | ');
}

/**
 * @param {Element} control
 * @returns {string} The checked value, or the number checked if it differs from one.
 */
function checkedIn(control) {
  const held = itemNodes(control).filter((item) => item.getAttribute('aria-checked') === 'true');
  if (held.length !== 1) return `${held.length} items checked`;
  return held[0]?.getAttribute(table.VALUE_ATTRIBUTE) ?? '';
}

/**
 * @param {Document} doc
 * @returns {string} the identifiers the table is showing, in the order it shows
 *   them.
 */
function shownIds(doc) {
  return tableRows(doc)
    .map((row) => row.getAttribute('data-bghsa-ghsa') ?? '')
    .join(' ');
}

/**
 * @param {readonly import('../src/list/table.js').TableRow[]} rows
 * @param {import('../src/list/table.js').ViewState} [state] The view the
 *   table is drawn under.
 * @returns {{ doc: Document, root: Element }}
 */
function tableOver(rows, state = table.defaultViewState()) {
  const doc = listPage('list-page-triage.html');
  cache.setStorage(fakeStorage());
  table.setViewState(doc, state);
  /** @type {Map<string, import('../src/list/table.js').RowSource>} */
  const sources = new Map();
  for (const row of rows) {
    if (row.ghsaId === null) continue;
    sources.set(row.ghsaId, {
      row: listRow(row.ghsaId, '2026-08-01T00:00:00Z'),
      seenAt: AT,
    });
  }
  const root = table.injectTable(doc, { rows: rows.slice(), at: AT, sources });
  if (root === null) throw new Error('the page offered no anchor');
  return { doc, root };
}

test('the controls offer every value the table holds', async () => {
  const doc = listPage('list-page-triage.html');
  table.setViewState(doc, table.defaultViewState());
  await render(doc, { [keyFor('GHSA-jmvx-2wfw-xfgj')]: entryOf(TRIAGE_RECORD, 'triage') });

  const sort = one(doc, `#${table.ROOT_ID} .bghsa-list-sort`);
  const offered = itemsOf(sort);
  const wanted = table.SORTS.map((each) => each.label).join(' | ');
  assert.ok(offered === wanted, `the sort offers: ${offered}`);
  assert.ok(
    offered === 'Default | Highest severity | Longest waiting',
    `the sort labels: ${offered}`
  );

  const filters = Array.from(doc.querySelectorAll(`#${table.ROOT_ID} [${table.FACET_ATTRIBUTE}]`))
    .map((control) => control.getAttribute(table.FACET_ATTRIBUTE) ?? '')
    .join(' ');
  assert.ok(
    filters === 'waiting severity owner state patch backports embargo',
    `the filters offered: ${filters}`
  );

  assert.ok(
    itemsOf(filterIn(doc, 'owner')) === `${table.ANY_LABEL} | samuelkarp`,
    `the owner filter offers: ${itemsOf(filterIn(doc, 'owner'))}`
  );
  assert.ok(
    itemsOf(filterIn(doc, 'waiting')) === 'Any | Blocked on the reporter',
    `the waiting filter offers: ${itemsOf(filterIn(doc, 'waiting'))}`
  );

  const reset = one(doc, `#${table.ROOT_ID} .bghsa-list-reset`);
  assert.ok((reset.textContent ?? '') === table.RESET_LABEL, `the reset reads: ${reset.textContent}`);
});

/**
 * @returns {{ doc: Document, root: Element }}
 */
function ownedTable() {
  return tableOver([
    sortRow('GHSA-aaaa-aaaa-aaaa', { read: true, owners: ['ada'] }),
    sortRow('GHSA-bbbb-bbbb-bbbb', { read: true, owners: ['zoe'] }),
  ]);
}

/**
 * @param {Document} doc
 * @param {string} facet
 * @returns {string} The filter summary text.
 */
function summaryOf(doc, facet) {
  return (
    one(doc, `#${table.ROOT_ID} [${table.FACET_ATTRIBUTE}="${facet}"] > summary`).textContent ?? ''
  );
}

test('a filter menu says to a screen reader what it is and whether it is open', () => {
  const { doc } = ownedTable();
  const control = filterIn(doc, 'owner');

  // The native details element exposes its open state to assistive technology.
  assert.ok(control.tagName.toLowerCase() === 'details', `the control is a ${control.tagName}`);
  const box = one(doc, `#${table.ROOT_ID} .bghsa-list-controls`);
  assert.ok(box.querySelector('[aria-expanded]') === null, 'a control carries aria-expanded');

  const summary = one(doc, `#${table.ROOT_ID} [${table.FACET_ATTRIBUTE}="owner"] > summary`);
  assert.ok(summary.getAttribute('role') === 'button', 'the summary does not say it is a button');
  assert.ok(
    summary.getAttribute('aria-haspopup') === 'menu',
    'the summary does not say it opens a menu'
  );

  const body = one(doc, `#${table.ROOT_ID} [${table.FACET_ATTRIBUTE}="owner"] details-menu`);
  assert.ok(body.getAttribute('role') === 'menu', 'the menu does not say it is one');
  assert.ok(
    body.getAttribute('aria-label') === 'Owner',
    `the menu is labeled: ${body.getAttribute('aria-label')}`
  );

  for (const item of itemNodes(control)) {
    assert.ok(item.getAttribute('role') === 'menuitemradio', 'an item is not a menu item');
    assert.ok(item.hasAttribute('aria-checked'), 'an item does not say whether it is held');
  }
});

test('a menu marks the item the view is holding to, and marks no other', () => {
  const { doc } = ownedTable();
  assert.ok(checkedIn(filterIn(doc, 'owner')) === '', `a filter came up holding: ${checkedIn(filterIn(doc, 'owner'))}`);
  assert.ok(summaryOf(doc, 'owner') === 'Owner', `the summary reads: ${summaryOf(doc, 'owner')}`);

  press(filterIn(doc, 'owner'), 'ada');
  assert.ok(
    checkedIn(filterIn(doc, 'owner')) === 'ada',
    `the owner filter marks: ${checkedIn(filterIn(doc, 'owner'))}`
  );
  assert.ok(summaryOf(doc, 'owner') === 'Owner: ada', `the summary reads: ${summaryOf(doc, 'owner')}`);
  const sort = one(doc, `#${table.ROOT_ID} .bghsa-list-sort`);
  assert.ok(checkedIn(sort) === table.DEFAULT_SORT, `the sort marks: ${checkedIn(sort)}`);

  press(filterIn(doc, 'owner'), 'zoe');
  assert.ok(
    checkedIn(filterIn(doc, 'owner')) === 'zoe',
    `after a second press: ${checkedIn(filterIn(doc, 'owner'))}`
  );
});

test('pressing an item changes the view and navigates nowhere', () => {
  const { doc, root } = ownedTable();
  const box = one(doc, `#${table.ROOT_ID} .bghsa-list-controls`);
  assert.ok(box.querySelector('[href]') === null, 'a control would navigate');
  for (const item of box.querySelectorAll(`[${table.VALUE_ATTRIBUTE}]`)) {
    assert.ok(item.tagName.toLowerCase() === 'button', `an item is a ${item.tagName}`);
    assert.ok(item.getAttribute('type') === 'button', 'an item would submit the form it sits in');
  }

  press(filterIn(doc, 'owner'), 'ada');
  assert.ok(shownIds(doc) === 'GHSA-aaaa-aaaa-aaaa', `the rows ada owns: ${shownIds(doc)}`);
  assert.ok(doc.getElementById(table.ROOT_ID) === root, 'the whole table was rebuilt');

  press(filterIn(doc, 'owner'), '');
  assert.ok(
    shownIds(doc) === 'GHSA-aaaa-aaaa-aaaa GHSA-bbbb-bbbb-bbbb',
    `the whole table is back: ${shownIds(doc)}`
  );
});

test('the button in a menu header closes it', () => {
  const { doc } = ownedTable();
  const control = filterIn(doc, 'owner');
  control.setAttribute('open', '');
  const close = one(doc, `#${table.ROOT_ID} [${table.FACET_ATTRIBUTE}="owner"] .SelectMenu-closeButton`);
  assert.ok(
    (close.querySelector('[aria-label]')?.getAttribute('aria-label') ?? '') === 'Close menu',
    'the close button says nothing about what it does'
  );
  /** @type {HTMLElement} */ (/** @type {unknown} */ (close)).click();
  assert.ok(!control.hasAttribute('open'), 'the menu stayed open');
});

test('a filter that keeps nothing says so', () => {
  const { doc } = tableOver([
    sortRow('GHSA-aaaa-aaaa-aaaa', {
      read: true,
      owners: ['ada'],
      severity: 'high',
      severityLabel: 'High',
    }),
    sortRow('GHSA-bbbb-bbbb-bbbb', {
      read: true,
      owners: ['zoe'],
      severity: 'low',
      severityLabel: 'Low',
    }),
  ]);
  press(filterIn(doc, 'owner'), 'ada');
  press(filterIn(doc, 'severity'), 'Low');
  assert.ok(shownIds(doc) === '', `rows under a filter nothing matches: ${shownIds(doc)}`);
  const empty = textOf(doc, `#${table.ROOT_ID} .bghsa-list-empty`);
  assert.ok(empty === table.EMPTY_TEXT, `what stands in for the rows: ${empty}`);
  assert.ok(empty === 'No matches', `the wording: ${empty}`);
  const count = textOf(doc, `#${table.ROOT_ID} .bghsa-list-count`);
  assert.ok(count === '0 of 2 advisories', `the count: ${count}`);
});

test('the reload control is held while the filters keep no row', () => {
  const rows = [
    sortRow('GHSA-aaaa-aaaa-aaaa', { read: true, owners: ['ada'], severityLabel: 'High' }),
    sortRow('GHSA-bbbb-bbbb-bbbb', { read: true, owners: ['zoe'], severityLabel: 'Low' }),
  ];
  const { doc } = tableOver(rows);
  /** @returns {boolean} */
  const held = () => one(doc, `#${table.ROOT_ID} .bghsa-list-reload`).hasAttribute('disabled');
  assert.ok(!held(), 'the control is held over rows');
  press(filterIn(doc, 'owner'), 'ada');
  press(filterIn(doc, 'severity'), 'Low');
  assert.ok(held(), 'the control stands ready over no rows');
  press(filterIn(doc, 'severity'), '');
  assert.ok(!held(), 'the control stayed held once a row showed again');

  const drawn = tableOver(rows, {
    ...table.defaultViewState(),
    filters: { owner: 'ada', severity: 'Low' },
  }).doc;
  assert.ok(
    one(drawn, `#${table.ROOT_ID} .bghsa-list-reload`).hasAttribute('disabled'),
    'a table drawn under filters that keep no row offers the control'
  );
});

test('a table holding no advisory at all says nothing about a filter', () => {
  const { doc } = tableOver([]);
  assert.ok(doc.querySelector(`#${table.ROOT_ID} .bghsa-list-empty`) === null, 'a filter was blamed');
  assert.ok(textOf(doc, `#${table.ROOT_ID} .bghsa-list-count`) === '0 advisories', 'the count');
});

/**
 * @param {Document} doc
 * @returns {boolean} whether the reset is offered.
 */
function resetPressable(doc) {
  return !one(doc, `#${table.ROOT_ID} .bghsa-list-reset`).hasAttribute('disabled');
}

test('the reset is offered only where there is something to reset', () => {
  const { doc } = ownedTable();
  assert.strictEqual(resetPressable(doc), false, 'the table came up filtered or sorted');

  press(filterIn(doc, 'owner'), 'ada');
  assert.strictEqual(resetPressable(doc), true, 'a filter is holding the table');

  press(filterIn(doc, 'owner'), '');
  assert.strictEqual(resetPressable(doc), false, 'the filter was put back');

  press(one(doc, `#${table.ROOT_ID} .bghsa-list-sort`), 'severity');
  assert.strictEqual(resetPressable(doc), true, 'a sort is holding the table');

  press(one(doc, `#${table.ROOT_ID} .bghsa-list-sort`), table.DEFAULT_SORT);
  assert.strictEqual(resetPressable(doc), false, 'the sort was put back');
});

test('the reset goes back to the default order and drops every filter', () => {
  const { doc } = tableOver([
    sortRow('GHSA-aaaa-aaaa-aaaa', {
      read: true,
      owners: ['ada'],
      triage: 'evaluating',
      severity: 'low',
      severityLabel: 'Low',
    }),
    sortRow('GHSA-bbbb-bbbb-bbbb', {
      read: true,
      owners: ['zoe'],
      severity: 'critical',
      severityLabel: 'Critical',
    }),
  ]);
  press(one(doc, `#${table.ROOT_ID} .bghsa-list-sort`), 'severity');
  assert.ok(shownIds(doc) === 'GHSA-bbbb-bbbb-bbbb GHSA-aaaa-aaaa-aaaa', `sorted: ${shownIds(doc)}`);
  press(filterIn(doc, 'owner'), 'ada');
  assert.ok(shownIds(doc) === 'GHSA-aaaa-aaaa-aaaa', `sorted and filtered: ${shownIds(doc)}`);

  /** @type {HTMLElement} */ (
    /** @type {unknown} */ (one(doc, `#${table.ROOT_ID} .bghsa-list-reset`))
  ).click();

  assert.ok(shownIds(doc) === 'GHSA-aaaa-aaaa-aaaa GHSA-bbbb-bbbb-bbbb', `back to the default: ${shownIds(doc)}`);
  const sort = one(doc, `#${table.ROOT_ID} .bghsa-list-sort`);
  assert.ok(
    checkedIn(sort) === table.DEFAULT_SORT,
    `the sort control still names the sort that was: ${checkedIn(sort)}`
  );
  assert.ok(
    checkedIn(filterIn(doc, 'owner')) === '',
    `the owner filter still names the owner it was holding: ${checkedIn(filterIn(doc, 'owner'))}`
  );
});

test('a read landing leaves the sort and the filter a maintainer picked alone', async () => {
  const ghsaId = 'GHSA-bbbb-bbbb-bbbb';
  const { doc } = tableOver([
    sortRow('GHSA-aaaa-aaaa-aaaa', {
      read: true,
      owners: ['ada'],
      triage: 'evaluating',
      waitingSince: '2026-08-20T00:00:00Z',
    }),
    sortRow(ghsaId, { waitingSince: '2026-01-01T00:00:00Z' }),
  ]);
  assert.ok(shownIds(doc) === `GHSA-aaaa-aaaa-aaaa ${ghsaId}`, `the default order: ${shownIds(doc)}`);
  press(one(doc, `#${table.ROOT_ID} .bghsa-list-sort`), 'waiting');
  press(filterIn(doc, 'owner'), 'ada');
  assert.ok(
    shownIds(doc) === `${ghsaId} GHSA-aaaa-aaaa-aaaa`,
    `by waiting under the owner filter: ${shownIds(doc)}`
  );

  const detail = parseDetail.parseDetail(
    /** @type {Document} */ (/** @type {unknown} */ (parseHTML(detailHtml(ghsaId, 'Triage')).document))
  );
  const applied = await table.applyEntry(doc, ghsaId, {
    record: detail,
    observedAt: AT - 30 * MINUTE,
    state: 'triage',
  });
  assert.ok(applied, 'no row was replaced');

  // Updating a row preserves its visibility and position until the next render.
  assert.ok(shownIds(doc) === `${ghsaId} GHSA-aaaa-aaaa-aaaa`, `after the read: ${shownIds(doc)}`);
  const row = /** @type {Element} */ (tableRows(doc)[0]);
  assert.ok(
    chipLine(row) === 'Never reviewed[Label--secondary bghsa-tone-danger] |' +
      ' High, unconfirmed[Label--secondary bghsa-dim]',
    `the row took the read in: ${chipLine(row)}`
  );
  assert.ok(
    itemsOf(filterIn(doc, 'severity')) === 'Any | High | None',
    `the severity filter after the read: ${itemsOf(filterIn(doc, 'severity'))}`
  );

  table.refreshBody(doc);
  assert.ok(shownIds(doc) === 'GHSA-aaaa-aaaa-aaaa', `once the table settles: ${shownIds(doc)}`);
});

test('a read for a row a filter is holding out of view still reaches the table', async () => {
  const ghsaId = 'GHSA-bbbb-bbbb-bbbb';
  const { doc } = tableOver([
    sortRow('GHSA-aaaa-aaaa-aaaa', { read: true, owners: ['ada'] }),
    sortRow(ghsaId, { read: true, owners: ['zoe'] }),
  ]);
  press(filterIn(doc, 'owner'), 'ada');
  assert.ok(shownIds(doc) === 'GHSA-aaaa-aaaa-aaaa', `under the owner filter: ${shownIds(doc)}`);

  const detail = parseDetail.parseDetail(
    /** @type {Document} */ (/** @type {unknown} */ (parseHTML(detailHtml(ghsaId, 'Triage')).document))
  );
  const applied = await table.applyEntry(doc, ghsaId, {
    record: detail,
    observedAt: AT - 30 * MINUTE,
    state: 'triage',
  });
  assert.ok(!applied, 'a row a filter is holding out of view was drawn');
  press(filterIn(doc, 'severity'), 'High');
  press(filterIn(doc, 'owner'), '');
  assert.ok(shownIds(doc) === ghsaId, `the row the read filled in: ${shownIds(doc)}`);
});

test('a re-render keeps the view a maintainer picked', async () => {
  const low = 'GHSA-aaaa-aaaa-aaaa';
  const high = 'GHSA-bbbb-bbbb-bbbb';
  const doc = pageOf(listHtml({ ...REF, state: 'triage', ids: [low, high] }));
  table.setViewState(doc, table.defaultViewState());
  /** @type {Record<string, unknown>} */
  const held = {
    [keyFor(low)]: entryOf(storedDetail(low, 'Draft', 'Low'), 'triage'),
    [keyFor(high)]: entryOf(storedDetail(high, 'Triage', 'High'), 'triage'),
  };
  await render(doc, held);
  assert.ok(shownIds(doc) === `${low} ${high}`, `the default order: ${shownIds(doc)}`);

  press(one(doc, `#${table.ROOT_ID} .bghsa-list-sort`), 'severity');
  assert.ok(shownIds(doc) === `${high} ${low}`, `the highest severity first: ${shownIds(doc)}`);
  press(filterIn(doc, 'severity'), 'Low');
  assert.ok(shownIds(doc) === low, `held to the low severity: ${shownIds(doc)}`);

  await render(doc, held);
  const sort = one(doc, `#${table.ROOT_ID} .bghsa-list-sort`);
  assert.ok(checkedIn(sort) === 'severity', 'the sort was lost when the table was drawn again');
  assert.ok(
    checkedIn(filterIn(doc, 'severity')) === 'Low',
    'the filter was lost when the table was drawn again'
  );
  assert.ok(shownIds(doc) === low, `the rows after the table was drawn again: ${shownIds(doc)}`);

  press(filterIn(doc, 'severity'), 'High');
  assert.ok(shownIds(doc) === high, `the row the filter keeps: ${shownIds(doc)}`);
});

test("the controls go out of view with the table, and the toggle stays", async () => {
  const doc = listPage('list-page-triage.html');
  table.setViewState(doc, table.defaultViewState());
  await render(doc);
  const controls = one(doc, `#${table.ROOT_ID} .bghsa-list-controls`);
  assert.ok(!controls.classList.contains(table.HIDDEN_CLASS), 'the controls came up hidden');

  toggleIn(doc).click();
  assert.ok(controls.classList.contains(table.HIDDEN_CLASS), "the controls stayed on GitHub's view");
  assert.ok(
    !one(doc, `#${table.ROOT_ID} .bghsa-list-toggle`).classList.contains(table.HIDDEN_CLASS),
    'the toggle went out of view with them'
  );

  toggleIn(doc).click();
  assert.ok(!controls.classList.contains(table.HIDDEN_CLASS), 'the controls did not come back');
});

/**
 * The triage fixture read as a draft of the given repository that is ready
 * to publish once both of its open pull requests are approved: title,
 * description, and scoring confirmed, a backport target on each pull
 * request's branch, and one complete package with a patched version per
 * target.
 *
 * @param {{ owner: string, repo: string }} ref
 * @param {string} ghsaId
 * @returns {Promise<import('../src/common/parse-detail.js').ParsedDetail>}
 */
async function readyDraft(ref, ghsaId) {
  const draft = /** @type {import('../src/common/parse-detail.js').ParsedDetail} */ (
    structuredClone(/** @type {object} */ (TRIAGE_RECORD))
  );
  const fork = `${ref.owner}/${ref.repo}-${ghsaId.toLowerCase()}`;
  const pulls = draft.fork?.pullRequests ?? [];
  draft.state = 'Draft';
  draft.ghsaId = ghsaId;
  draft.ref = { ...ref, ghsaId };
  draft.fork = {
    cloneUrl: null,
    repository: fork,
    deleteUrl: null,
    pullRequests: pulls.map((pull) => ({ ...pull, url: `/${fork}/pull/${pull.number}` })),
  };
  draft.packages = [
    { ecosystem: 'go', name: 'example.com/drawer', affected: '< 1.0.1', patched: '1.1.0, 1.0.1' },
  ];
  const fingerprints = await tracking.fingerprints(draft);
  const comment = draft.comments.find((entry) => entry.id === '282847');
  if (comment === undefined || comment.stateComment === null) {
    throw new Error('no snapshot on comment 282847');
  }
  const snapshot = JSON.parse(comment.stateComment.raw);
  const by = { by: 'samuelkarp', at: '2026-08-25T18:04:11Z' };
  snapshot.confirmed = {
    title: { ...by, fp: fingerprints.title },
    description: { ...by, fp: fingerprints.description },
    scoring: { ...by, fp: fingerprints.scoring },
  };
  snapshot.backports = pulls.map((pull) => pull.baseRef);
  comment.stateComment.raw = JSON.stringify(snapshot, null, 2);
  return draft;
}

const APPROVED = { approvals: 2, changesRequested: false, observedAt: OBSERVED };

const PRIVATE_MERGE_BOX = fixture('merge-box-private.json');

test('a ready draft starts its row with a green Ready chip, and one unmet condition takes it away', async () => {
  const ghsaId = 'GHSA-jmvx-2wfw-xfgj';
  const record = await readyDraft(REF, ghsaId);

  const ready = listPage('list-page-triage.html');
  await render(ready, {
    [keyFor(ghsaId)]: { ...entryOf(record, 'draft'), reviews: { 1: APPROVED, 2: APPROVED } },
  });

  const unapproved = listPage('list-page-triage.html');
  await render(unapproved, {
    [keyFor(ghsaId)]: {
      ...entryOf(record, 'draft'),
      reviews: { 1: APPROVED, 2: { ...APPROVED, changesRequested: true } },
    },
  });

  assert.ok(
    !chipsIn(unapproved).includes('Ready'),
    `chips with a change request present: ${chipsIn(unapproved)}`
  );
  assert.strictEqual(
    chipsIn(ready),
    `Ready[Label--secondary bghsa-tone-success-muted] | ${chipsIn(unapproved)}`
  );
});

test(
  'a draft waiting only on reviews has its merge boxes read and gains the chip; no other draft has its merge boxes read',
  { timeout: 10_000 },
  async () => {
    const ref = { owner: 'ready-reads', repo: 'repo' };
    const base = `/${ref.owner}/${ref.repo}/security/advisories`;
    const waiting = 'GHSA-aaaa-aaaa-aaaa';
    const unconfirmed = 'GHSA-bbbb-bbbb-bbbb';
    const triage = 'GHSA-cccc-cccc-cccc';
    const reviewed = 'GHSA-dddd-dddd-dddd';
    const unread = 'GHSA-eeee-eeee-eeee';
    const ids = [waiting, unconfirmed, triage, reviewed, unread];
    /** @param {string} ghsaId @returns {string[]} */
    const mergeBoxes = (ghsaId) =>
      [1, 2].map(
        (number) =>
          `/${ref.owner}/${ref.repo}-${ghsaId.toLowerCase()}/pull/${number}/page_data/merge_box`
      );

    await allowing(ref, async () => {
      const storage = fakeStorage();
      cache.setStorage(storage);
      const put = async (/** @type {string} */ ghsaId, /** @type {unknown} */ record) => {
        await cache.putAdvisory({ ...ref, ghsaId }, record, { storage, at: clockAt });
      };
      await put(waiting, await readyDraft(ref, waiting));
      const drifted = await readyDraft(ref, unconfirmed);
      drifted.title = 'A title nobody confirmed';
      await put(unconfirmed, drifted);
      await put(triage, { ...(await readyDraft(ref, triage)), state: 'Triage' });
      await put(reviewed, await readyDraft(ref, reviewed));
      await cache.putReviews({ ...ref, ghsaId: reviewed }, { 1: APPROVED, 2: APPROVED }, { storage });

      /** @type {Record<string, string>} */
      const pages = {
        [`${base}?state=triage`]: listHtml({ ...ref, state: 'triage', ids: [] }),
        ...doneLists(ref),
      };
      for (const ghsaId of ids) {
        for (const path of mergeBoxes(ghsaId)) pages[path] = PRIVATE_MERGE_BOX;
      }
      const fetch = fakeFetch(pages);
      // The merge box requests stay pending until the refresh has read the
      // advisories and walked the lists.
      /** @type {() => void} */
      let answer = () => {};
      const answered = new Promise((resolve) => {
        answer = () => resolve(undefined);
      });
      /** @type {string[]} */
      const asked = [];
      /** @type {import('../src/common/write.js').WriteFetch} */
      const send = async (url, init) => {
        if (String(url).endsWith('/page_data/merge_box')) {
          asked.push(String(url));
          await answered;
        }
        return fetch.send(url, init);
      };
      const doc = pageOf(listHtml({ ...ref, state: 'draft', ids }));
      /** @returns {string} */
      const chipsOfWaiting = () => {
        const row = tableRows(doc).find((item) => item.getAttribute('data-bghsa-ghsa') === waiting);
        return row === undefined ? '' : chipLine(row);
      };

      await table.render(doc);
      assert.ok(
        !chipsOfWaiting().startsWith('Ready'),
        `before the merge box requests are sent: ${chipsOfWaiting()}`
      );
      const refreshing = table.refresh(doc, {
        storage,
        fetch: send,
        wait: advance,
        href: `https://github.com${base}?state=draft`,
      });
      await until('asked for the merge boxes', () => asked.length === 2);
      await quiet();
      assert.ok(
        !chipsOfWaiting().startsWith('Ready'),
        `before the merge box responses arrive: ${chipsOfWaiting()}`
      );
      answer();
      await refreshing;
      assert.ok(chipsOfWaiting().startsWith('Ready['), `after the refresh: ${chipsOfWaiting()}`);
      await quiet();

      assert.deepStrictEqual(
        fetch.urls.filter((url) => url.endsWith('/page_data/merge_box')).sort(),
        mergeBoxes(waiting)
      );
      const stored = await cache.getAdvisory({ ...ref, ghsaId: waiting }, { storage });
      assert.deepStrictEqual(Object.keys(stored?.reviews ?? {}).sort(), ['1', '2']);
    });
  }
);

test(
  'the stored approvals setting draws the Ready chip, and a higher one takes it away without a request',
  { timeout: 10_000 },
  async () => {
    const ref = { owner: 'ready-approvals', repo: 'repo' };
    const ghsaId = 'GHSA-aaaa-aaaa-aaaa';
    const doc = pageOf(listHtml({ ...ref, state: 'draft', ids: [ghsaId] }));
    const storage = fakeStorage();
    const finished = () => ({
      next: null,
      started: true,
      complete: true,
      startedAt: clockAt,
      completedAt: clockAt,
      pages: 1,
      failures: 0,
      stalled: false,
      abandonedAt: 0,
    });

    await allowing(ref, async () => {
      goTo(`/${ref.owner}/${ref.repo}/security/advisories`);
      await cache.putList(
        ref,
        {
          walks: { triage: finished(), draft: finished(), published: finished(), closed: finished() },
          rows: {},
        },
        { storage, at: clockAt }
      );
      await cache.putAdvisory({ ...ref, ghsaId }, await readyDraft(ref, ghsaId), {
        storage,
        at: clockAt,
      });
      const once = { ...APPROVED, approvals: 1 };
      await cache.putReviews({ ...ref, ghsaId }, { 1: once, 2: once }, { storage });
      cache.setStorage(storage);
      approvals.setStorage(
        fakeStorage({ [approvals.STORAGE_KEY]: { [`${ref.owner}/${ref.repo}`]: 1 } })
      );

      /** @type {string[]} */
      const sent = [];
      const held = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: async (/** @type {unknown} */ url) => {
          sent.push(String(url));
          throw new Error('the surface sent a request');
        },
      });
      Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: doc });
      /** @returns {string} */
      const drawn = () => {
        const row = tableRows(doc)[0];
        return row === undefined ? '' : chipLine(row);
      };
      // The startup refresh can begin and end within one poll of until, so
      // its progress chip arriving in the page is recorded as it happens.
      let refreshing = false;
      const Observer = /** @type {typeof MutationObserver} */ (
        /** @type {any} */ (doc.defaultView).MutationObserver
      );
      const progressSeen = new Observer((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node.nodeType !== 1) continue;
            const added = /** @type {Element} */ (node);
            if (added.matches('.bghsa-list-progress') || added.querySelector('.bghsa-list-progress')) {
              refreshing = true;
            }
          }
        }
      });
      progressSeen.observe(/** @type {Element} */ (doc.documentElement), { childList: true, subtree: true });
      try {
        // Page mutations and the refresh that start begins both draw the
        // table again. Wait for the refresh to end before changing the
        // setting.
        table.start()?.disconnect();
        await until('drew the Ready chip', () => drawn().startsWith('Ready['));
        await until('began its refresh', () => refreshing);
        await until('ended its refresh', () => table.progressOf(doc) === null);
        await quiet();

        await approvals.save(`${ref.owner}/${ref.repo}`, 2);
        await until('took the Ready chip away', () => drawn() !== '' && !drawn().includes('Ready'));
        await quiet();
        assert.deepStrictEqual(sent, [], 'saving the new setting sent a request');
      } finally {
        progressSeen.disconnect();
        table.stop(doc);
        approvals.setStorage(null);
        // @ts-expect-error the global is put back the way it was found.
        delete globalThis.document;
        if (held === undefined) {
          // @ts-expect-error as above.
          delete globalThis.fetch;
        } else {
          Object.defineProperty(globalThis, 'fetch', held);
        }
      }
    });
  }
);

test(
  "a draft read over the network has every merge box read again and its row follows the new reviews, and a draft from a fresh cache entry keeps its stored reviews",
  { timeout: 10_000 },
  async () => {
    const ref = { owner: 'ready-refresh', repo: 'repo' };
    const base = `/${ref.owner}/${ref.repo}/security/advisories`;
    const gains = 'GHSA-aaaa-aaaa-aaaa';
    const loses = 'GHSA-bbbb-bbbb-bbbb';
    const fails = 'GHSA-cccc-cccc-cccc';
    const fresh = 'GHSA-dddd-dddd-dddd';
    const ids = [gains, loses, fails, fresh];
    /** @param {string} ghsaId @param {number} number @returns {string} */
    const mergeBox = (ghsaId, number) =>
      `/${ref.owner}/${ref.repo}-${ghsaId.toLowerCase()}/pull/${number}/page_data/merge_box`;
    const once = { ...APPROVED, approvals: 1 };
    /** @type {Record<string, import('../src/common/parse-detail.js').ParsedDetail>} */
    const records = {};
    for (const ghsaId of ids) records[ghsaId] = await readyDraft(ref, ghsaId);

    // An advisory page here is only its identifier, read as that advisory's
    // ready draft.
    const parsing = parseDetail.parseDetail;
    parseDetail.parseDetail = (doc) => {
      const ghsaId = (doc.body?.textContent ?? '').trim();
      const record = records[ghsaId];
      return record === undefined ? parsing(doc) : structuredClone(record);
    };
    try {
      await allowing(ref, async () => {
        const storage = fakeStorage();
        cache.setStorage(storage);
        /** @type {(ghsaId: string, at: number, reviews: Record<string, import('../src/common/cache.js').ReviewResult>) => Promise<void>} */
        const put = async (ghsaId, at, reviews) => {
          await cache.putAdvisory({ ...ref, ghsaId }, records[ghsaId], { storage, at });
          await cache.putReviews({ ...ref, ghsaId }, reviews, { storage });
        };
        const stale = clockAt - 30 * MINUTE;
        await put(gains, stale, { 1: once, 2: once });
        await put(loses, stale, { 1: APPROVED, 2: APPROVED });
        await put(fails, stale, { 1: APPROVED, 2: APPROVED });
        await put(fresh, clockAt, { 1: APPROVED, 2: APPROVED });

        /** @type {Record<string, string>} */
        const pages = {
          [`${base}?state=triage`]: listHtml({ ...ref, state: 'triage', ids: [] }),
          ...doneLists(ref),
          [mergeBox(gains, 1)]: PRIVATE_MERGE_BOX,
          [mergeBox(gains, 2)]: PRIVATE_MERGE_BOX,
          [mergeBox(loses, 1)]: PRIVATE_MERGE_BOX,
          [mergeBox(loses, 2)]: fixture('merge-box-changes-requested.json'),
          // The first merge box of `fails` answers 404.
          [mergeBox(fails, 2)]: PRIVATE_MERGE_BOX,
          [mergeBox(fresh, 1)]: PRIVATE_MERGE_BOX,
          [mergeBox(fresh, 2)]: PRIVATE_MERGE_BOX,
        };
        for (const ghsaId of ids) {
          pages[`${base}/${ghsaId}`] = `<!doctype html><html><body>${ghsaId}</body></html>`;
        }
        const fetch = fakeFetch(pages);
        const doc = pageOf(listHtml({ ...ref, state: 'draft', ids }));
        /** @param {string} ghsaId @returns {boolean} */
        const ready = (ghsaId) => {
          const row = tableRows(doc).find((item) => item.getAttribute('data-bghsa-ghsa') === ghsaId);
          return row !== undefined && chipLine(row).startsWith('Ready[');
        };
        /** @returns {string} */
        const drawn = () => ids.map((ghsaId) => `${ghsaId}=${ready(ghsaId)}`).join(' ');

        await table.render(doc);
        assert.strictEqual(
          drawn(),
          `${gains}=false ${loses}=true ${fails}=true ${fresh}=true`,
          'before the refresh'
        );
        await table.refresh(doc, {
          storage,
          fetch: fetch.send,
          wait: advance,
          href: `https://github.com${base}?state=draft`,
        });
        await until('followed the new reviews', () => ready(gains) && !ready(loses) && !ready(fails));
        await quiet();

        assert.strictEqual(
          drawn(),
          `${gains}=true ${loses}=false ${fails}=false ${fresh}=true`,
          'after the refresh'
        );
        // A later report of `fails` from its fresh entry may ask again for
        // the result the failed read removed.
        assert.deepStrictEqual(
          [...new Set(fetch.urls.filter((url) => url.endsWith('/page_data/merge_box')))].sort(),
          [gains, loses, fails].flatMap((ghsaId) => [mergeBox(ghsaId, 1), mergeBox(ghsaId, 2)])
        );
        const failed = await cache.getAdvisory({ ...ref, ghsaId: fails }, { storage });
        assert.deepStrictEqual(Object.keys(failed?.reviews ?? {}), ['2']);
      });
    } finally {
      parseDetail.parseDetail = parsing;
    }
  }
);

test(
  "a refresh ends with a draft first by its readiness when its merge boxes answer after the advisory reads",
  { timeout: 10_000 },
  async () => {
    const ref = { owner: 'ready-late', repo: 'repo' };
    const base = `/${ref.owner}/${ref.repo}/security/advisories`;
    const above = 'GHSA-aaaa-aaaa-aaaa';
    const gains = 'GHSA-zzzz-zzzz-zzzz';
    /** @param {number} number @returns {string} */
    const mergeBox = (number) =>
      `/${ref.owner}/${ref.repo}-${gains.toLowerCase()}/pull/${number}/page_data/merge_box`;
    const record = await readyDraft(ref, gains);

    // The advisory page of `gains` is only its identifier, read as its ready
    // draft.
    const parsing = parseDetail.parseDetail;
    parseDetail.parseDetail = (doc) =>
      (doc.body?.textContent ?? '').trim() === gains ? structuredClone(record) : parsing(doc);
    try {
      await allowing(ref, async () => {
        const storage = fakeStorage();
        cache.setStorage(storage);
        // `above` is fresh and held back by a change request, and `gains` is
        // stale with too few approvals until its merge boxes answer.
        await cache.putAdvisory({ ...ref, ghsaId: above }, await readyDraft(ref, above), {
          storage,
          at: clockAt,
        });
        const requested = { ...APPROVED, changesRequested: true };
        await cache.putReviews({ ...ref, ghsaId: above }, { 1: requested, 2: requested }, { storage });
        await cache.putAdvisory({ ...ref, ghsaId: gains }, record, {
          storage,
          at: clockAt - 30 * MINUTE,
        });
        const once = { ...APPROVED, approvals: 1 };
        await cache.putReviews({ ...ref, ghsaId: gains }, { 1: once, 2: once }, { storage });

        const fetch = fakeFetch({
          [`${base}?state=triage`]: listHtml({ ...ref, state: 'triage', ids: [] }),
          ...doneLists(ref),
          [`${base}/${gains}`]: `<!doctype html><html><body>${gains}</body></html>`,
          [mergeBox(1)]: PRIVATE_MERGE_BOX,
          [mergeBox(2)]: PRIVATE_MERGE_BOX,
        });
        const doc = pageOf(listHtml({ ...ref, state: 'draft', ids: [gains, above] }));
        const options = {
          storage,
          fetch: send,
          wait: advance,
          href: `https://github.com${base}?state=draft`,
        };
        // The merge boxes answer once the walk, which reads the lists and the
        // advisory, has ended and the refresh has drawn what it read. The
        // refresh then waits on the merge boxes alone.
        /** @type {Promise<void> | null} */
        let walked = null;
        /** @type {import('../src/common/write.js').WriteFetch} */
        async function send(url, init) {
          if (String(url).endsWith('/page_data/merge_box')) {
            if (walked === null) {
              const parsed = table.pageOf(doc);
              if (parsed === null) throw new Error('the page did not read as a list');
              // Join the walk while it runs. A call after it ends would start
              // another.
              const running = table.walkProgress(doc, 'open') !== null;
              const ending = running ? table.walk(doc, parsed, options) : Promise.resolve();
              walked = ending.then(async () => {
                // The merge boxes answer after the walk ends. The refresh's
                // final draw must wait for their reads.
                await table.passFor(doc, options)();
                await new Promise((resolve) => setTimeout(resolve, 0));
              });
            }
            await walked;
          }
          return fetch.send(url, init);
        }
        table.setViewState(doc, table.defaultViewState());
        await table.render(doc);
        assert.strictEqual(shownIds(doc), `${above} ${gains}`, 'before the refresh');

        await table.refresh(doc, options);
        assert.strictEqual(shownIds(doc), `${gains} ${above}`, 'when the refresh ends');
        assert.deepStrictEqual(
          fetch.urls.filter((url) => url.endsWith('/page_data/merge_box')).sort(),
          [mergeBox(1), mergeBox(2)]
        );
      });
    } finally {
      parseDetail.parseDetail = parsing;
    }
  }
);

test('a draft whose reviews arrive moves ahead of the rows above it on the next draw', async () => {
  const ref = { owner: 'ready-order', repo: 'repo' };
  const above = 'GHSA-aaaa-aaaa-aaaa';
  const gains = 'GHSA-zzzz-zzzz-zzzz';
  const doc = pageOf(listHtml({ ...ref, state: 'draft', ids: [gains, above] }));
  const storage = fakeStorage();
  cache.setStorage(storage);
  try {
    for (const ghsaId of [above, gains]) {
      await cache.putAdvisory({ ...ref, ghsaId }, await readyDraft(ref, ghsaId), {
        storage,
        at: clockAt,
      });
    }
    await table.render(doc);
    assert.strictEqual(shownIds(doc), `${above} ${gains}`, 'before the reviews arrive');

    await cache.putReviews({ ...ref, ghsaId: gains }, { 1: APPROVED, 2: APPROVED }, { storage });
    await table.render(doc);
    assert.strictEqual(shownIds(doc), `${gains} ${above}`, 'after the reviews arrive');
  } finally {
    cache.setStorage(null);
  }
});
