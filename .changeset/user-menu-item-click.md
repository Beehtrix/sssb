---
'@sssb/create': patch
'@sssb/tools': patch
---

### The generated app's specs press a user-menu item as one step that is tried again whole

**Kind.** scaffold

**Action.** optional

**What changed.** The specs opened the user menu with `openUserMenu(page)` and then pressed an item. When the menu
closed between the two (the page frame mounts again when the session changes, as it does right after a second factor is
set up), the press waited for an item that was gone until the test timed out. `tests/page-frame.ts` now has
`clickUserMenuItem(page, '<item test id>')`, which opens the menu and presses the item as one step, trying both again
until it takes, and the specs use it.

**To adopt.** If your app kept the starter's specs, copy `clickUserMenuItem` (and the `openUserMenuOnce` it shares with
`openUserMenu`) into your `tests/page-frame.ts`, and replace each `await openUserMenu(page)` followed by a press of a
`menu-…` item with `await clickUserMenuItem(page, 'menu-…')`.

**Now deletable.** Retries or waits added around a user-menu item's press.
