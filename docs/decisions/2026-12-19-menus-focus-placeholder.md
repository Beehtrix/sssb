# SSSB's menus drop Mantine's focus placeholder, and the bell becomes a dialog

2026-12-19 · `fix/menu-focus-placeholder` · safeinsights/sssb#990

axe reported `aria-required-children` on SSSB's open menus. Mantine's `Menu` renders a focusable placeholder `div`
inside the dropdown's `role="menu"` unless `withInitialFocusPlaceholder` is false, and a menu may hold only menu items.

- **Set on each menu, not in the base theme.** The user menu and the team switcher pass
  `withInitialFocusPlaceholder={false}` themselves, which holds on every host they render on (the server's frame and
  the static demo). A default in SSSB's base theme would also change an app's own menus, which is the app's call; an
  app that wants it sets the same default in its `themeOverride`.
- **The bell is a popover, not a menu.** With the placeholder gone the bell still failed: its dropdown holds a title,
  an empty-state line and notification rows in a scroll area, none of them menu items. A feed to read is not a list of
  actions, so the bell is a Mantine `Popover`, whose dropdown is `role="dialog"`, named by its title
  (`aria-labelledby`). It traps focus and returns it, as the menu did: focus moves into the dialog on open, and back to
  the bell on Escape. The rows were never menu items, so nothing a screen reader offered is lost. The trigger, the
  test ids and `onOpen` are unchanged.
- **Without the placeholder, an opened menu focuses its first item**, on a mouse open too, so that item shows its
  hover shade. That is the WAI-ARIA menu pattern, and arrow keys still move between items. Kept. The Opus review noted
  that a held Enter on the trigger can repeat into that item, Sign out when an app offers no Profile or Security.
  The showcase's e2e axe scan of the open popovers (`apps/showcase/tests/e2e/a11y.spec.ts`) now runs every rule but
  `region`, the bell included; the seed gives that person no notices, so it scans the empty bell, and the component
  test scans one with rows.
- **The bell's feed scrolls from the keyboard.** Its scroll viewport is focusable and named by the title. Most notices
  render no link, so before this a long feed could not be scrolled without a pointer (an existing gap the review found).
- **Pinned by `packages/kit/src/components/menus-a11y.test.tsx`**, which opens each of the three, runs axe on the page,
  and checks that axe evaluated the rule (`aria-required-children` for a menu, `aria-dialog-name` for the dialog). It
  uses `MantineProvider env="test"`, since under jsdom a transition leaves the dropdown `display: none`, which axe skips
  as hidden. It was seen red on all three before the change. Removing the prop from the user menu, or `trapFocus` from
  the bell, turns it red again. `returnFocus` alone is not pinned, since `trapFocus` returns focus too.
