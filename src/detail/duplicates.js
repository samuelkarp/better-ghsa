'use strict';

globalThis.bghsa ??= /** @type {BghsaNamespace} */ ({});

// The manifest orders content scripts; under Node the dependencies are named here.
if (typeof require === 'function') {
  require('../common/text.js');
  require('../common/merge.js');
  require('../common/parse-list.js');
  require('../common/record.js');
  require('../common/cache.js');
  require('../common/crawl.js');
  require('./tracking.js');
}

/**
 * One advisory closed as a duplicate of another. A value its page lacks comes
 * from its list row.
 *
 * @typedef {object} Duplicate
 * @property {string} ghsaId
 * @property {string | null} openedAt When it was reported.
 * @property {string | null} reporter The login that opened it.
 * @property {string | null} state Its advisory state, as read.
 */

/**
 * The duplicates of one advisory, from the advisories cached for its repository.
 *
 * @typedef {object} Duplicates
 * @property {Duplicate[]} duplicates The duplicates, oldest report first.
 * @property {boolean} complete Whether every list was walked to its last page
 *   and every advisory the lists name has been read. Advisories not read may be
 *   duplicates too.
 */

(() => {
  const DUPLICATE_REASON = 'duplicate';

  /**
   * GHSA identifiers are case-insensitive.
   *
   * @param {string} ghsaId
   * @returns {string}
   */
  function fold(ghsaId) {
    return ghsaId.toLowerCase();
  }

  /**
   * A duplicate reference is free text (REQUIREMENTS.md section 6). Only a
   * reference that is exactly the identifier names the advisory.
   *
   * @param {import('../common/parse-detail.js').ParsedDetail} advisory
   * @param {string} ghsaId The identifier of the duplicated advisory.
   * @returns {boolean} Whether the advisory's tracking state names it a
   *   duplicate of that advisory.
   */
  function isDuplicateOf(advisory, ghsaId) {
    const merged = globalThis.bghsa.merge.mergeSnapshots(advisory.comments);
    const closure = globalThis.bghsa.tracking.closureOf(merged);
    return (
      closure.reason === DUPLICATE_REASON &&
      closure.duplicateOf !== null &&
      fold(closure.duplicateOf) === fold(ghsaId)
    );
  }

  /**
   * Find the advisories whose closure reason is duplicate and whose duplicate
   * reference is this advisory's identifier (REQUIREMENTS.md section 6). The
   * cache supplies the answer without a request.
   *
   * @param {import('../common/parse-detail.js').AdvisoryRef} ref The duplicated advisory.
   * @param {import('../common/cache.js').CacheOptions} [options]
   * @returns {Promise<Duplicates>}
   */
  async function find(ref, options = {}) {
    const cache = globalThis.bghsa.cache;
    const held = await cache.getList(ref, options);
    const entries = await cache.repositoryAdvisories(ref, options);
    if (entries === null) return { duplicates: [], complete: false };

    const duplicated = fold(ref.ghsaId);
    const list = globalThis.bghsa.crawl.listFrom(held?.record);
    // A list not walked to its last page may name advisories its rows lack.
    let complete = Object.keys(globalThis.bghsa.parseList.STATES).every(
      (state) => list.walks[state]?.complete === true
    );
    /** @type {Map<string, import('../common/parse-list.js').ListRow>} */
    const listed = new Map();
    for (const entry of Object.values(list.rows)) {
      const ghsaId = entry.row.ghsaId;
      if (ghsaId !== null && fold(ghsaId) !== duplicated) listed.set(fold(ghsaId), entry.row);
    }

    /** @type {Duplicate[]} */
    const found = [];
    for (const [id, cached] of entries) {
      if (id === duplicated) continue;
      const advisory = globalThis.bghsa.record.advisoryFrom(cached.record);
      if (advisory === null) continue;
      const row = listed.get(id);
      listed.delete(id);
      if (isDuplicateOf(advisory, ref.ghsaId)) {
        found.push({
          ghsaId: row?.ghsaId ?? advisory.ghsaId ?? id,
          openedAt: advisory.reportedAt ?? row?.openedAt ?? null,
          reporter: advisory.reporter ?? row?.reporter ?? null,
          state: advisory.state ?? row?.state ?? null,
        });
      }
    }
    // Any rows left over name advisories we have yet to read.
    if (listed.size > 0) complete = false;

    // A duplicate without a report time comes last, and equal times keep
    // identifier order.
    const instantOf = globalThis.bghsa.text.instantOf;
    found.sort((left, right) => {
      const [first, second] = [instantOf(left.openedAt), instantOf(right.openedAt)];
      if (first === second) {
        return left.ghsaId < right.ghsaId ? -1 : left.ghsaId > right.ghsaId ? 1 : 0;
      }
      if (first === null) return 1;
      if (second === null) return -1;
      return first - second;
    });

    return { duplicates: found, complete };
  }

  const exported = {
    find,
  };

  globalThis.bghsa.duplicates = exported;

  if (typeof module !== 'undefined') {
    module.exports = exported;
  }
})();
