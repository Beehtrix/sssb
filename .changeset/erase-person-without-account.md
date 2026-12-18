---
'@sssb/kit': minor
---

### An operator can erase a person the identity provider does not hold

**Kind.** seam

**Action.** optional

**What changed.** An operator can now erase what the app holds about a person with no account at the identity provider
in the tenant: an invitee who never signed up, or an outside sender of inbound mail. `requestErasureWithoutAccount`
(`@sssb/kit/server-lib/personal-data`) opens a held erasure by the person's address, with a reason code recorded on its
first event. Its run is the ordinary one, but it asks the provider nothing about a person it does not hold, beyond
revoking invitations to the address; if someone comes to hold the address before it starts erasing, it is blocked
(`account-exists`) for an operator to cancel (one the replay after a backup restore resumes is not). It is refused where the provider does hold
the person, or another person's open erasure holds the address (erase them by their account then).
`eraseWithoutAccountPOST` (`@sssb/kit/server-lib/personal-data-operator-handlers`) is the operators' route for it,
and `PersonalDataRequestsScreen` offers it when a search finds nobody, if its glue passes `onRequestEraseWithoutAccount`.
It is not for an account deleted at the provider directly: it erases by address, so everything keyed by that account's
id (its people-directory row, notifications and preferences, audit actor, agreement acceptances, and an app's
`match: 'id'` rows) would stay while the request reads `done`. That case comes with an erasure by the old id
(safeinsights/sssb#804), and its reason code with it.

**To adopt.** In an app that mounts the operators' handlers, add the route and pass the screen the call. The route asks
for a recent second factor where the deployment requires one, so make the call through the `run` of
`useSecondFactorStepUp` (`@sssb/kit/components/auth/second-factor-step-up`), as your other operator calls do, and
render its `dialog` once; a plain `fetch` gets a 403 `second-factor-step-up` there:

```ts
// src/app/api/personal-data/people/erase-without-account/route.ts
export { eraseWithoutAccountPOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
```

```tsx
// const { run, dialog } = useSecondFactorStepUp(client, { securityHref })
onRequestEraseWithoutAccount={async (email, reason) => {
    const response = await run(() =>
        fetch('/api/personal-data/people/erase-without-account', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email, reason }),
        }),
    )
    if (!response.ok) throw new Error(`erase without an account answered ${response.status}`)
}}
```

Only operators may use it (it authorizes `manageAll`'s `approve`). Confirm the address is the requester's before you
erase by it: the app cannot.
