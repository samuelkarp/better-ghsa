'use strict';

const test = require('node:test');
const assert = require('node:assert');

const cache = require('../src/common/cache.js');
const duplicates = require('../src/detail/duplicates.js');

const { fakeStorage } = require('../test-support/storage.js');
const support = require('../test-support/duplicates.js');

const REPO = { owner: 'git-utensils', repo: 'Spoon-Knife' };

/** The advisory whose duplicates the tests look for. */
const DUPLICATED = 'GHSA-jmvx-2wfw-xfgj';

const REF = { ...REPO, ghsaId: DUPLICATED };

/**
 * @param {string} suffix Four characters.
 * @returns {string} A GHSA identifier ending in the suffix.
 */
function ghsa(suffix) {
  return `GHSA-aaaa-bbbb-${suffix}`;
}

/**
 * @param {Parameters<typeof support.advisory>[1]} fields
 * @returns {Record<string, unknown>} What a read of the advisory's page stores.
 */
function advisory(fields) {
  return support.advisory(REPO, fields);
}

/**
 * @param {string} ghsaId
 * @param {string} [reportedAt] When it was reported.
 * @returns {Record<string, unknown>} An advisory closed as a duplicate of {@link DUPLICATED}.
 */
function duplicateOfIt(ghsaId, reportedAt) {
  return advisory({
    ghsaId,
    reportedAt,
    closure: { reason: 'duplicate', duplicateOf: DUPLICATED },
  });
}

/**
 * @param {Parameters<typeof support.cached>[1]} listed The advisories the lists name.
 * @param {readonly Record<string, unknown>[]} read The advisories whose pages were read.
 * @param {Record<string, unknown>} [walks] Each list's walk. Defaults to every
 *   list walked to its last page.
 * @returns {Promise<import('../test-support/storage.js').FakeStorage>}
 */
function cached(listed, read, walks) {
  return support.cached(REPO, listed, read, walks);
}

/**
 * @param {import('../src/common/parse-detail.js').AdvisoryRef} ref
 * @param {import('../src/common/cache.js').CacheOptions} options
 * @returns {Promise<{ ghsaIds: string[], complete: boolean }>} The duplicates
 *   found, each by its identifier.
 */
async function found(ref, options) {
  const held = await duplicates.find(ref, options);
  return { ghsaIds: held.duplicates.map((duplicate) => duplicate.ghsaId), complete: held.complete };
}

test('an advisory closed as a duplicate of this one is one of its duplicates', async () => {
  const duplicate = ghsa('dddd');
  const other = ghsa('oooo');
  const storage = await cached(
    [DUPLICATED, duplicate, other],
    [
      advisory({ ghsaId: DUPLICATED, state: 'Draft' }),
      duplicateOfIt(duplicate),
      advisory({ ghsaId: other, closure: { reason: 'not a vulnerability' } }),
    ]
  );
  assert.deepStrictEqual(await found(REF, { storage }), {
    ghsaIds: [duplicate],
    complete: true,
  });
});

test('a duplicate reference names this advisory in any letter case', async () => {
  const lower = ghsa('llll');
  const upper = ghsa('uuuu');
  const storage = await cached(
    [lower, upper],
    [
      advisory({
        ghsaId: lower,
        closure: { reason: 'duplicate', duplicateOf: DUPLICATED.toLowerCase() },
      }),
      advisory({
        ghsaId: upper,
        closure: { reason: 'duplicate', duplicateOf: DUPLICATED.toUpperCase() },
      }),
    ]
  );
  const lowerRef = { ...REPO, ghsaId: DUPLICATED.toLowerCase() };
  assert.deepStrictEqual((await found(REF, { storage })).ghsaIds, [lower, upper]);
  assert.deepStrictEqual((await found(lowerRef, { storage })).ghsaIds, [lower, upper]);
});

test('only a reference that is exactly the identifier names this advisory', async () => {
  // The duplicate field accepts free text (REQUIREMENTS.md section 6).
  const references = [
    'GHSA-cm76-qm8v-3j95',
    ` ${DUPLICATED}`,
    `see ${DUPLICATED}`,
    `https://github.com/git-utensils/Spoon-Knife/security/advisories/${DUPLICATED}`,
    'https://github.com/git-utensils/Spoon-Knife/issues/412',
  ];
  const ids = references.map((_, at) => ghsa(`r00${at}`));
  const storage = await cached(
    ids,
    references.map((duplicateOf, at) =>
      advisory({ ghsaId: ids[at] ?? '', closure: { reason: 'duplicate', duplicateOf } })
    )
  );
  assert.deepStrictEqual(await found(REF, { storage }), { ghsaIds: [], complete: true });
});

test('a reference kept under another closure reason names no duplicate', async () => {
  const kept = ghsa('kkkk');
  const storage = await cached(
    [kept],
    [advisory({ ghsaId: kept, closure: { reason: 'out of scope', duplicateOf: DUPLICATED } })]
  );
  assert.deepStrictEqual((await found(REF, { storage })).ghsaIds, []);
});

test('a duplicate counts in whatever state GitHub holds it', async () => {
  const open = ghsa('tttt');
  const storage = await cached(
    [open],
    [
      advisory({
        ghsaId: open,
        state: 'Triage',
        closure: { reason: 'duplicate', duplicateOf: DUPLICATED },
      }),
    ]
  );
  assert.deepStrictEqual((await found(REF, { storage })).ghsaIds, [open]);
});

test('an advisory is not a duplicate of itself', async () => {
  const storage = await cached([DUPLICATED], [duplicateOfIt(DUPLICATED)]);
  // The page and the lists may spell the identifier in different cases.
  for (const ghsaId of [DUPLICATED, DUPLICATED.toLowerCase()]) {
    assert.deepStrictEqual(
      await found({ ...REPO, ghsaId }, { storage }),
      { ghsaIds: [], complete: true },
      ghsaId
    );
  }
});

test('a duplicate of a duplicate is not a duplicate of this advisory', async () => {
  const direct = ghsa('dddd');
  const indirect = ghsa('iiii');
  const storage = await cached(
    [direct, indirect],
    [
      duplicateOfIt(direct),
      advisory({ ghsaId: indirect, closure: { reason: 'duplicate', duplicateOf: direct } }),
    ]
  );
  assert.deepStrictEqual((await found(REF, { storage })).ghsaIds, [direct]);
});

test('a closure reason from outside the organization names no duplicate', async () => {
  // Only snapshots from organization members are honored (REQUIREMENTS.md section 4).
  const outsider = ghsa('nnnn');
  const storage = await cached(
    [outsider],
    [
      advisory({
        ghsaId: outsider,
        role: null,
        closure: { reason: 'duplicate', duplicateOf: DUPLICATED },
      }),
    ]
  );
  assert.deepStrictEqual((await found(REF, { storage })).ghsaIds, []);
});

test('duplicates are ordered by when they were opened, oldest first', async () => {
  const second = ghsa('aaaa');
  const third = ghsa('bbbb');
  const first = ghsa('cccc');
  const storage = await cached(
    [second, third, first],
    [
      duplicateOfIt(second, '2026-06-01T00:00:00Z'),
      duplicateOfIt(third, '2026-09-01T00:00:00Z'),
      duplicateOfIt(first, '2026-03-01T00:00:00Z'),
    ]
  );
  assert.deepStrictEqual((await found(REF, { storage })).ghsaIds, [first, second, third]);
});

test('duplicates opened at an unknown time come last, in identifier order', async () => {
  const unknown = ghsa('aaaa');
  const known = ghsa('mmmm');
  const unreadable = ghsa('zzzz');
  const storage = await cached(
    // Listed out of identifier order.
    [unreadable, known, unknown],
    [
      duplicateOfIt(unreadable, 'some time ago'),
      duplicateOfIt(known, '2026-06-01T00:00:00Z'),
      duplicateOfIt(unknown),
    ]
  );
  assert.deepStrictEqual((await found(REF, { storage })).ghsaIds, [known, unknown, unreadable]);
});

test('duplicates opened at the same time keep identifier order', async () => {
  const later = ghsa('zzzz');
  const earlier = ghsa('aaaa');
  const storage = await cached(
    [later, earlier],
    [duplicateOfIt(later, '2026-06-01T00:00:00Z'), duplicateOfIt(earlier, '2026-06-01T00:00:00Z')]
  );
  assert.deepStrictEqual((await found(REF, { storage })).ghsaIds, [earlier, later]);
});

test('a duplicate carries who opened it, when, and its state', async () => {
  const closed = ghsa('cccc');
  const open = ghsa('oooo');
  const closure = { reason: 'duplicate', duplicateOf: DUPLICATED };
  const storage = await cached(
    [closed, open],
    [
      advisory({
        ghsaId: closed,
        closure,
        reporter: 'prakleumas',
        reportedAt: '2026-03-14T08:00:00Z',
      }),
      advisory({
        ghsaId: open,
        state: 'Triage',
        closure,
        reporter: 'samuelkarp',
        reportedAt: '2026-05-02T08:00:00Z',
      }),
    ]
  );
  assert.deepStrictEqual((await duplicates.find(REF, { storage })).duplicates, [
    {
      ghsaId: closed,
      openedAt: '2026-03-14T08:00:00Z',
      reporter: 'prakleumas',
      state: 'Closed',
    },
    {
      ghsaId: open,
      openedAt: '2026-05-02T08:00:00Z',
      reporter: 'samuelkarp',
      state: 'Triage',
    },
  ]);
});

test('a duplicate takes what its page lacks from its list row', async () => {
  const duplicate = ghsa('dddd');
  const storage = await cached(
    [{ ghsaId: duplicate, openedAt: '2026-03-14T08:00:00Z', reporter: 'prakleumas', state: 'Closed' }],
    [
      advisory({
        ghsaId: duplicate,
        state: null,
        closure: { reason: 'duplicate', duplicateOf: DUPLICATED },
      }),
    ]
  );
  assert.deepStrictEqual((await duplicates.find(REF, { storage })).duplicates, [
    {
      ghsaId: duplicate,
      openedAt: '2026-03-14T08:00:00Z',
      reporter: 'prakleumas',
      state: 'Closed',
    },
  ]);
});

test('an advisory not read leaves the duplicates incomplete', async () => {
  const duplicate = ghsa('dddd');
  const unread = ghsa('uuuu');
  const storage = await cached([duplicate, unread], [duplicateOfIt(duplicate)]);
  assert.deepStrictEqual(await found(REF, { storage }), {
    ghsaIds: [duplicate],
    complete: false,
  });
});

test('the advisory in hand does not have to be read', async () => {
  const duplicate = ghsa('dddd');
  const storage = await cached([DUPLICATED, duplicate], [duplicateOfIt(duplicate)]);
  assert.deepStrictEqual(await found(REF, { storage }), {
    ghsaIds: [duplicate],
    complete: true,
  });
});

test('a list not walked to its last page leaves the duplicates incomplete', async () => {
  const duplicate = ghsa('dddd');
  const { walk } = support;
  const every = support.everyWalk();
  /** @type {[string, Record<string, unknown>][]} */
  const cases = [
    // The page the lists were first seen on stores a record before any other list is walked.
    ['only the triage list walked', { triage: walk() }],
    ['the closed list never walked', { ...every, closed: undefined }],
    [
      'the closed list part way',
      { ...every, closed: walk({ complete: false, completedAt: 0, next: '?page=2' }) },
    ],
    [
      'the closed list abandoned',
      { ...every, closed: walk({ complete: false, completedAt: 0, stalled: true, abandonedAt: 3 }) },
    ],
  ];
  for (const [name, walks] of cases) {
    const storage = await cached([duplicate], [duplicateOfIt(duplicate)], walks);
    assert.deepStrictEqual(
      await found(REF, { storage }),
      { ghsaIds: [duplicate], complete: false },
      name
    );
  }
});

test('a directly visited duplicate shows before the first list walk', async () => {
  const duplicate = ghsa('dddd');
  const storage = fakeStorage();
  await cache.putAdvisory({ ...REPO, ghsaId: duplicate }, duplicateOfIt(duplicate), { storage });
  assert.deepStrictEqual(await found(REF, { storage }), { ghsaIds: [duplicate], complete: false });
});

test('a duplicate read after the last list walk shows alongside listed duplicates', async () => {
  const listed = ghsa('aaaa');
  const direct = ghsa('bbbb');
  const storage = await cached([DUPLICATED, listed], [duplicateOfIt(listed), duplicateOfIt(direct)]);
  const other = { ...REPO, repo: REPO.repo + '-fork', ghsaId: ghsa('cccc') };
  const record = support.advisory(other, {
    ghsaId: other.ghsaId,
    closure: { reason: 'duplicate', duplicateOf: DUPLICATED },
  });
  await cache.putAdvisory(other, record, { storage });
  const local = { ...storage, getKeys: async () => Object.keys(storage.entries) };
  assert.deepStrictEqual(await found(REF, { storage: local }), {
    ghsaIds: [listed, direct],
    complete: true,
  });
});

test('a failed cache lookup leaves the duplicates incomplete even after a full walk', async () => {
  const storage = await cached([DUPLICATED], []);
  const local = {
    ...storage,
    getKeys: async () => {
      throw new Error('storage unavailable');
    },
  };
  assert.deepStrictEqual(await found(REF, { storage: local }), { ghsaIds: [], complete: false });
});

test('another repository holds none of this advisory\'s duplicates', async () => {
  const duplicate = ghsa('dddd');
  const storage = await cached([duplicate], [duplicateOfIt(duplicate)]);
  const elsewhere = { owner: 'git-utensils', repo: 'Fork-Knife', ghsaId: DUPLICATED };
  assert.deepStrictEqual(await found(elsewhere, { storage }), {
    ghsaIds: [],
    complete: false,
  });
});
