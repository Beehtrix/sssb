---
'@sssb/kit': minor
---

### SSSB's page screens sit inside your own page, and take your classes by part

**Kind.** seam

**Action.** optional

**What changed.** A new published subpath, `@sssb/kit/components/screen-layout`, has `ScreenLayout`, a provider your
frame renders once around the page, and the types `ScreenLayoutOptions` and `ScreenPart`. It reaches `SecurityScreen`,
`ProfileScreen`, `OrgScreen`, `AuditListScreen`, `PersonalDataRequestsScreen` and `PersonalDataHeldNoticeScreen`,
which take the same keys as props, a prop winning:

- `embedded`: no `main`, no width and no vertical padding, for a frame that brings its own `main`. The screen keeps its
  `h1`.
- `classNames` and `styles`: a class and inline styles for each part: `root`, `heading`, `card`, `table`, `button`,
  and buttons by weight, `primaryButton`, `secondaryButton` and `dangerButton`. Every part carries `data-part`, and a
  button's names both (`data-part="button dangerButton"`).
- `bare`: cards carry no border, padding or radius of the screen's setting, only the defaults of Mantine's Card
  stylesheet, none of them inline, so a `card` class loaded after Mantine's styles replaces them.

Each screen also takes `headingId`, the id of your own heading for the page: the screen then renders no `h1`, and the
security screen focuses your heading where it focused its own. Each screen's props are exported as a type
(`SecurityScreenProps`, `OrgScreenProps` and so on). `SecurityScreen` takes `continueTo`, by prop or through
`SecurityScreenContext`: a path on this origin it offers as Continue to a signed-in person who is not pending, so a
screen that mounts again after the second factor still offers the way on. `RealPendingSecurityScreen`
(`@sssb/kit/adapters/real/pending-security-screen`) takes `continueTo` too, and provides it through that context. Each
screen's root now carries `data-part="root"`, and its cards and buttons their parts. The whole-page root's vertical padding is unchanged, but it is now an inline style rather than Mantine's `py`,
so a theme default for `Container`'s padding now reaches these six screens. Nothing else changes unless you pass a
key.

**To adopt.** Nothing, unless your frame brings its own `main` or heading. Then render
`<ScreenLayout embedded>{children}</ScreenLayout>` in `src/components/app-frame.tsx`, around the page, and pass a
screen `headingId="…"` where your page heads it, giving that heading `tabIndex={-1}`. To restyle, pass
`classNames={{ card: '…', primaryButton: '…' }}` there, with `bare` when a `card` class should set the cards' border,
padding and radius. Parts reach the six screens' own cards and buttons only. What they hold from elsewhere is not a part yet
(safeinsights/sssb#695): the profile's notification, agreement and personal-data sections, the team screen's webhook
endpoints card keep Mantine's bordered cards, and the security screen's set-up, confirm-identity and backup-code steps
Mantine's default buttons, whatever `bare` and `classNames` say. A security page that knows where a signed-in person was going passes
`continueTo`, after checking it is a path on your own origin.

**Now deletable.** A wrapper that strips or hides a screen's `main` or `h1`, and stylesheet rules that select these six
screens' own cards or buttons through Mantine's internal class names or the screens' test ids (not the sections and
steps named above, which are not parts yet).
