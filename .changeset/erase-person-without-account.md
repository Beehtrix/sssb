---
'@sssb/kit': minor
---

### An operator can erase a person the identity provider does not hold

**Kind.** seam

**Action.** optional

**What changed.** An operator can now erase what the app holds about a person with no account at the identity provider
in the tenant: an invitee who never signed up, an outside sender of inbound mail, an account deleted at the provider
directly. `requestErasureWithoutAccount` (`@sssb/kit/server-lib/personal-data`) opens a held erasure by the person's
address, with a reason code recorded on its first event. Its run is the ordinary one, but it asks the provider nothing
about a person it does not hold, beyond revoking invitations to the address; if someone comes to hold the address
before it starts erasing, it is blocked (`account-exists`) for an operator to cancel. It is refused where the provider does hold
the person, or another person's open erasure holds the address (erase them by their account then).
`eraseWithoutAccountPOST` (`@sssb/kit/server-lib/personal-data-operator-handlers`) is the operators' route for it,
and `PersonalDataRequestsScreen` offers it when a search finds nobody, if its glue passes `onRequestEraseWithoutAccount`.

**To adopt.** In an app that mounts the operators' handlers, add the route and pass the screen the call:

```ts
// src/app/api/personal-data/people/erase-without-account/route.ts
export { eraseWithoutAccountPOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
```

```tsx
onRequestEraseWithoutAccount={async (email, reason) => {
    await post('/api/personal-data/people/erase-without-account', { email, reason })
}}
```

Only operators may use it (it authorizes `manageAll`'s `approve`). Confirm the address is the requester's before you
erase by it: the app cannot.
