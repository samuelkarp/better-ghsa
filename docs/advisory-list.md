# The advisory list

On a repository's advisory list,
`https://github.com/{owner}/{repo}/security/advisories`, the extension replaces
GitHub's rows with a table of open advisories in triage and draft. Published
and closed advisories appear in [the completed view](completed.md).

The default order puts advisories needing attention first. Chips under each
title show their status.

## The control bar

Above the table:

- "Show GitHub's view" restores GitHub's state tabs, query form, rows, and
  pagination. The button then reads "Show Better GHSA".
- "Show completed" and "Show statistics" open the other two views. Both toggles
  are hidden in GitHub's view.

The toggles sit at the right end of the bar in every view.

The page opens on the extension's table. Reloading resets the selected view,
sort order, and filters.

The heading reads "Better GHSA" with a count: "N advisories", or "M of N
advisories" when filters exclude rows.

## What a row shows

- The advisory title as a link.
- The GHSA identifier, report date, and reporter's login, in the form
  `GHSA-xxxx-xxxx-xxxx opened 2026-03-14 by someone`.
- Status chips beneath that line.
- Owners' profile pictures linking to their accounts. This cell is empty when
  the advisory has no owners.
- GitHub's state, "Triage" or "Draft", in a separate cell.
- "Observed" with the UTC time the extension last read the advisory page, or
  "Not read" if it has not read the advisory.

The open and completed views use the same row builder. Both put the state and
observation time in the last two cells.

Unread rows show only the severity chip supplied by GitHub's list markup.
Other chips require data from the advisory page.

## The chips

**Ready**, on draft advisories. A green "Ready" chip appears first on a draft
that can be published under the conditions the
[detail panel lists](detail-panel.md#ready). The row compares the review results
cached with the advisory to the number of approvals the settings require for
the repository. Changing the required approvals for the repository redraws the
rows without a request.

**Waiting.** A stored triage value appears in sentence case: "Evaluating",
"Awaiting reporter", or "Awaiting maintainer input". Without a stored value,
the chip reflects the comments and timeline:

- "Never reviewed": an organization member has neither commented nor acted on
  the advisory.
- "New activity": the newest comment from outside the organization is newer
  than the latest maintainer comment or action.
- "Blocked on us": neither condition applies and triage is unset.

"Never reviewed" or "New activity" also appears alongside a stored triage
value. The derived chip comes first:

    [New activity] [Evaluating] [No patch yet] [High]

"Evaluating" and "Awaiting maintainer input" both require maintainer action.
Their chips display the stored value.

"Never reviewed", "Blocked on us", "Evaluating", and "Awaiting maintainer
input" use the stronger color for maintainer action. "New activity" and
"Awaiting reporter" use the quieter color.

The waiting filter prioritizes "Never reviewed", then "New activity", then who
the stored triage value is waiting on. Sorting follows the separate group
priorities below.

**Patch**, on draft advisories. "Patch in review" means the private fork has an
open pull request. "No patch yet" means it has none. "Unknown" means a pull
request's state could not be read.

The fork lists open pull requests only. Merging deletes the fork, and closed
pull requests are absent from its list. This chip measures patch preparation.

**Backports**, when targets are set. "Backports 1 of 3" counts targets with a
prepared pull request. The chip is pale yellow while any target lacks one and
pale green once every target has one. Without targets there is no chip.

**CVE.** The assigned identifier, "CVE requested", or "CVE not applicable".
The chip is pale green when it shows an assigned identifier.

**Severity.** The level with ", unconfirmed" appended until a maintainer
confirms the scoring. Confirmed severity uses a filled chip in GitHub's color
for that level. Unconfirmed severity is dimmed and unfilled. Unread rows also
have dimmed severity chips.

**Embargo.** One of "Embargo lifts 2026-04-01", "Embargo overdue since
2026-04-01", or "Embargo, no lift date".

## Order

By default:

1. Ready drafts precede every other advisory.
2. Draft advisories precede triage advisories.
3. Draft groups are ordered: embargo overdue, new activity, blocked on us,
   blocked on the reporter.
4. Triage groups are ordered: embargo overdue, blocked on us, never reviewed,
   new activity, blocked on the reporter.
5. Within each group, confirmed severities precede unconfirmed severities.
   Each is ordered highest first, followed by advisories without severity.
6. Then longest waiting first.

An advisory belongs to the first group it matches. Without a stored triage
value, it sorts with never reviewed in triage and blocked on us in draft.

Rows stay in place during background reads. The table sorts again after the
refresh finishes.

## Filters and sorts

Seven filter menus are available: "Waiting", "Severity", "Owner", "State",
"Patch", "Backports", and "Embargo". A selected value appears in the label,
as "Severity: Critical". "Any" clears that menu.

Menus offer values from the displayed rows. "None" appears when at least one
read advisory lacks a value and selects those advisories. Filters use available
values even before the advisory's detail page has been read. Unknown values on
unread advisories pass applicable filters.

"Patch" offers "In review" and "No patch". "Backports" offers "Outstanding"
and "Complete". "Embargo" offers "Overdue" and "In force"; an overdue embargo
matches both.

A draft with an unreadable pull request state shows "Unknown" and matches
neither patch value.

"Sort" offers:

- "Default": the order above.
- "Highest severity": confirmed severities first, then unconfirmed severities,
  each ordered by level.
- "Longest waiting": longest time in the current triage value first, with
  unknown waiting times last.

"Reset" clears every filter and restores the default sort. It is disabled
when the view already has those settings.

The table reads "No matches" when filters exclude every row.

## Reloading cached advisories

"Reload cached advisories" sits on the filter bar beside "Reset". It reads
the advisory page of every row the table shows, however recently the cache
last read it. The reads go through the queue shared with the other views, one
request per second, and the chip beside the heading counts them down as
"Loading open (2 left)...". Each row updates as its read lands. The button is
disabled while no row shows. It stays enabled during a reload, and a second
press queues only rows that reload has not taken.

A chip beside the row count in the heading counts the rows shown whose
advisory data comes from a read made before this page load, as "12 loaded
from cache". A row whose advisory has never been read is not counted. The
count follows the filters, drops as reads land, and the chip disappears at
zero.

## Reading and refreshing

The table initially displays cached data and the list markup already on the
page. At the start of each page load, a refresh walks the lists and reads the
open advisories' pages, stalest first. Each read updates its row in place. The
open table and the completed view ask the walk to read the completed
advisories' pages, and the statistics view asks for both. Before each list page
and each advisory read, the walk picks its next work from the view showing at
that moment, and the work of that view goes first:

- Open table or GitHub's view: the triage and draft lists, the open
  advisories' pages, the published and closed lists, then the completed
  advisories' pages.
- Completed view: the published and closed lists, the completed advisories'
  pages, then the open work that remains.
- Statistics view: all four lists, the open advisories' pages, then the
  completed advisories' pages.

Switching views moves the work of the view now showing ahead of the rest. A
request already sent finishes, a list set aside resumes at the page it stopped
on, and nothing already read is requested again. Opening the completed view
does not read an open advisory. Opening the completed view or the statistics
view asks for its reads at once: it joins the refresh running, or starts one
that does not walk a list finished during the page load and reads only stale
advisories. A refresh that starts while the completed view shows does not read
a completed advisory, and opening that view again reads the stale ones.

The list walk and the reads share one request queue per repository within a
tab. The statistics view sends a request of its own only for its "Reload
cached advisories" button, through the same queue. Background requests are
throttled to one per second within each queue. Requests from separate tabs
can occur closer together.

The heading shows "Loading open (12 left)..." while open advisories remain to
be read, the one being requested included, and keeps that count while the walk
serves another view first. It then shows "Loading completed (187 left)..." while
completed advisories remain to be read. It shows "Loading..." for the rest of
the refresh.
The progress chip disappears when the refresh finishes, once the four lists are
walked, the advisory pages the view showing asked for are read, and every merge
box request those reads started has answered, failed, or timed out.

Each list is walked once per page load. A page load starts when a page shows
the repository's advisory list. Moving between the list's tabs and the
repository's advisories keeps it. Moving to another repository or to any other
page ends it, and coming back to the list starts a new one, as does reloading
the page. Within a page load, later refreshes do not walk a finished list
again. They finish a list walk that stopped part way, and a list page that
fails three times in a row abandons its walk until the next page load. A list
walk an earlier page load left part way starts over from its first page.

Triage and draft advisories are reread when their observations are more than
five minutes old. Within a page load, refreshes start at least five minutes
apart, and a new page load refreshes at once. A new refresh waits until the
current one finishes. Leaving the list stops the refresh after its current
request. Coming back from an advisory resumes it.

After the extension reads a draft that meets every readiness condition except
approval, it reads the merge box data of the open pull requests in the private
fork. When the draft came from the network, the extension reads the merge box
data of every open pull request. When the draft came from a fresh cache entry,
it reads the merge box data only of open pull requests that are missing a cached
review result. These requests go out at once, outside the queue and its
throttle. The refresh finishes when every merge box request has answered,
failed, or timed out. The final redraw of the table then orders the drafts with
the ready ones first. Each result replaces the cached one and redraws its row.
When a merge box read fails, the extension removes the cached result for that
pull request. The row does not show Ready until a later read succeeds. When the
draft came from a fresh cache entry and every open pull request already has a
cached result, the extension does not send merge box requests.

A failed read of an advisory leaves its existing cached data visible.
Advisories without cached data remain marked "Not read". The list omits
failure banners.

## On a repository the settings do not list

On an unlisted repository, the extension adds only the settings button.
GitHub's advisory list remains visible. The extension does not read or store
advisory data or fetch advisory pages.

Adding the repository in settings starts the extension on the page. Removing
it stops the extension and restores GitHub's list.
