# The app's user-menu entries and the touch size reach both hosts through a provider

2026-12-18 · `feat/user-menu-items` · safeinsights/sssb#604

Two adopters asked for entries of their own in SSSB's user menu, and for 44 px rows and a 44 px bell on phones. One
keeps a person menu of its own because SSSB's takes no entries, so SSSB's real-mode sign-out fix (safeinsights/sssb#180)
never reaches it.

- **A provider as well as the props the issue proposed.** In real mode the menu is `RealUserMenu`, which the frame
  glue's server half builds (`frame-glue-props.tsx`) and hands to the client frame. Its props are written on the server, which cannot write a function of the client's: an entry's click handler, or the `hrefFor` that makes one router-agnostic component serve both hosts. (It could take a client component's element, but the app would then build the node twice, once per host, and pass it through a server helper that a test pins.) So `FrameControlsProvider`
  (`@sssb/kit/components/frame-controls`) carries `userMenuItems` and `size`, the app's client glue wraps the frame in
  it, and the menu reads it wherever it is rendered below. The static demo wraps `DemoShell` in the same provider, so
  `DemoShell` takes no new props. The precedent is `SecurityScreenContext`, which serves a screen a host renders through a
  component it cannot pass props through. A prop still wins over the provider. Rejected: data-only entries (a label and
  an address), which a server can serialise. They cannot open a dialog or run a handler, which an app's entry may well need.
- **The entries sit before Sign out, after SSSB's Profile and Security.** They are Mantine `Menu.Item`s, so they take the
  menu's keyboard handling and its `styles.item`, which is how the touch size reaches them too.
- **`'touch'` is a floor, not a size**: a 44 px minimum width and height on the menu's trigger and the bell's button,
  and on each row (`TOUCH_TARGET_PX`, WCAG 2.5.5). At the default nothing changes, so an app that
  does not ask sees the menu as before. One size for both controls, since both adopters asked for both.
- **The showcase uses both in both hosts**: a team entry (`src/components/app-menu-items.tsx`, router-agnostic like its nav)
  and the touch size. One e2e helper is run by both hosts' page-frame specs. **The starter does not use them**: it has
  no entry to add, and its menu stays as Mantine sizes it. The guide's `ui` topic says how to opt in.
- **Not included**: the bell's "seen apart from read" mode, which one adopter asked for in the same note. It needs a
  column and a decision, and stays deferred.
