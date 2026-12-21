'use strict';

const cache = require('../src/common/cache.js');
const schema = require('../src/common/schema.js');

const { fakeStorage } = require('./storage.js');

/** The lists a page load walks. */
const STATES = ['triage', 'draft', 'published', 'closed'];

/**
 * @param {Record<string, unknown>} [over] What differs from a walk that reached
 *   its last page.
 * @returns {Record<string, unknown>} One list's walk, as the crawl stores it.
 */
function walk(over = {}) {
  return {
    next: null,
    started: true,
    complete: true,
    startedAt: 1,
    completedAt: 2,
    pages: 1,
    failures: 0,
    stalled: false,
    abandonedAt: 0,
    ...over,
  };
}

/**
 * @returns {Record<string, unknown>} Every list walked to its last page.
 */
function everyWalk() {
  return Object.fromEntries(STATES.map((state) => [state, walk()]));
}

/**
 * @param {{ owner: string, repo: string }} repository
 * @param {{
 *   ghsaId: string,
 *   state?: string | null,
 *   closure?: Record<string, unknown> | null,
 *   role?: string | null,
 *   reporter?: string,
 *   reportedAt?: string,
 * }} fields The state is spelled as the advisory page shows it, and null is a
 *   page whose state could not be read. A null role is a state comment from
 *   outside the organization.
 * @returns {Record<string, unknown>} What a read of the advisory's page stores.
 */
function advisory(repository, fields) {
  const closure = fields.closure ?? null;
  const role = fields.role === undefined ? 'Member' : fields.role;
  return {
    ref: { ...repository, ghsaId: fields.ghsaId },
    ghsaId: fields.ghsaId,
    state: fields.state === undefined ? 'Closed' : fields.state,
    reporter: fields.reporter ?? null,
    reportedAt: fields.reportedAt ?? null,
    comments:
      closure === null
        ? []
        : [
            {
              id: '31',
              elementId: 'advisory-comment-31',
              author: 'samuelkarp',
              role,
              roles: role === null ? [] : [role],
              at: '2026-04-01T00:00:00Z',
              text: '',
              stateComment: schema.readSnapshot(
                JSON.stringify({
                  betterGhsa: '1.0',
                  seq: 1,
                  by: 'samuelkarp',
                  at: '2026-04-01T00:00:00Z',
                  closure,
                })
              ),
            },
          ],
    timeline: [],
  };
}

/**
 * @param {{ owner: string, repo: string }} repository
 * @param {readonly (string | { ghsaId: string } & Record<string, unknown>)[]} listed
 *   The advisories the lists name, each as its identifier or its list row.
 * @param {readonly Record<string, unknown>[]} read The advisories whose pages were read.
 * @param {Record<string, unknown>} [walks] Each list's walk. Defaults to every
 *   list walked to its last page.
 * @returns {Promise<import('./storage.js').FakeStorage>}
 */
async function cached(repository, listed, read, walks = everyWalk()) {
  const storage = fakeStorage();
  /** @type {Record<string, unknown>} */
  const rows = {};
  for (const named of listed) {
    const row = typeof named === 'string' ? { ghsaId: named } : named;
    rows[row.ghsaId] = { row: { ...row, ...repository }, state: 'closed', seenAt: 0 };
  }
  await cache.putList(repository, { walks, rows }, { storage, at: 0 });
  for (const record of read) {
    await cache.putAdvisory(
      { ...repository, ghsaId: /** @type {string} */ (record.ghsaId) },
      record,
      { storage, at: 0 }
    );
  }
  return storage;
}

module.exports = { walk, everyWalk, advisory, cached };
