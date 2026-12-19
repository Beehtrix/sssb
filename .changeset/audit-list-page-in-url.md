---
'@sssb/kit': minor
---

### The audit list pages with Previous and Next, and keeps its page in the URL

**Kind.** seam

**Action.** required

**What changed.** `AuditListScreen` shows one page at a time with Previous and Next in place of "Show more", so its
glue can keep the page in the address bar and a reload, Back and a shared link land on the same page. Its props
`hasMore` and `onLoadMore` are replaced by `hasPrevious`, `hasNext`, `onPrevious` and `onNext`, and the framework's
`auditList.loadMore` message by `auditList.previous`, `auditList.next` and `auditList.pages`. `parseAuditListQuery`
(`@sssb/kit/core/audit-list`) now also returns the page's `position` (`AuditListPosition`: the `cursor` it starts at,
and the `back` cursors of the pages before it, at most `AUDIT_LIST_BACK_MAX`, 20), refusing a malformed one as
`cursor` or `back`; `auditListQueryString(query, position)` writes it; `nextAuditListPosition` and
`previousAuditListPosition` move it. `loadAuditPage` takes `offerActors`, which offers the actor filter's options on a
later page too, for a screen that lands there. The static demo's twin pages the same way. The screen's test id
`audit-list-load-more` is gone: Previous and Next are `audit-list-previous` and `audit-list-next`, inside
`audit-list-pager`, marked `aria-disabled` rather than `disabled` when there is no page to go to; and
`audit-list-status` no longer takes the focus.

**To adopt.** In your activity glue, keep the page in the URL and move with history entries:

```tsx
<AuditListScreen
    hasPrevious={position.cursor !== undefined}
    hasNext={nextCursor !== null}
    onPrevious={() => router.push(url(query, previousAuditListPosition(position)))}
    onNext={() => {
        if (nextCursor !== null) router.push(url(query, nextAuditListPosition(position, nextCursor)))
    }}
    onQueryChange={(next) => router.replace(url(next))}
    {...rest}
/>
```

where `url(query, position)` is your path with `auditListQueryString(query, position)`. Your page passes
`parsed.position` to the glue, and sends a URL whose cursor `parseDbKeysetCursor` refuses to the plain path; the glue
fetches your route with `cursor` set to `position.cursor`, and with `actors=1` the first time it lands on a later page,
which your route passes on as `offerActors: params.get('actors') === '1'`. An override of `auditList.loadMore` in your
catalog goes (the conformance suite's `i18n-partition` check names it), and an end-to-end test that pressed
`audit-list-load-more` presses `audit-list-next`. SSSB's demonstration app's
`apps/showcase/src/app/[locale]/(protected)/org/activity/activity-glue.tsx` is the whole of it, reading through
`useKitFetch` (`@sssb/kit/components/kit-fetch`).

**Now deletable.** A "show more" list that appended pages of the audit trail on the client.
