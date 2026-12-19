---
'@sssb/kit': patch
---

### SSSB's menus pass axe when open, and the notification bell is a dialog

**Kind.** scaffold

**Action.** optional

**What changed.** Mantine's `Menu` puts a focusable placeholder inside the dropdown's `role="menu"`, and a menu may hold
only menu items, so axe reported `aria-required-children` on every open SSSB menu. The user menu and the team switcher
now set `withInitialFocusPlaceholder={false}`. The notification bell, whose rows are a feed to read rather than actions
to choose, is now a popover: its panel is a dialog named by its title (`data-testid="notification-panel"`), which takes
focus when it opens and gives it back to the bell on Escape. The bell's trigger, its `data-testid`s and `onOpen` are as
they were.

**To adopt.** Nothing. If your `themeOverride` set `Menu`'s `withInitialFocusPlaceholder: false` only to work around
this, you may remove it. An e2e that found the bell's panel by `role="menu"` finds it by `role="dialog"` now.

**Now deletable.** A `themeOverride` entry that turns off `Menu`'s initial-focus placeholder for SSSB's menus.
