---
'@sssb/kit': patch
'@sssb/create': patch
---

### A tour's Next keeps an open menu open, and a derail is said, focused and recovered from cleanly

**Kind.** none

**Action.** none

**What changed.** Several things the guided tour did wrong once its fixes met each other:

- Pressing Next, Back or Exit on the tour bar with a pointer no longer moves the keyboard focus to the bar. While a step's
  script had the app's menu open (a multi-select it was about to pick from), that focus move closed the menu and the
  pick missed. The keyboard still reaches and presses every button.
- Recovering into a step that lights first ("Back to the tour", or Next while derailed) no longer comes up derailed
  again on the page it has just returned to, so the next Next advances.
- A browser Back the page could not hold, landing just after a step's script ended, no longer becomes the step's place,
  so a remount there still comes up derailed.
- On a host whose pages reload, a browser Back or Forward that loads another page while a step's script is still
  running comes up derailed there, rather than running that step's script on the wrong page: a page that loaded by the
  browser's Back or Forward, or came back from its back-forward cache. Where the browser does not say how the page was
  loaded, a page where an earlier step began counts.
- The app's own `history.back()`, made within a moment of the tour moving the page, is no longer taken for the viewer's
  browser Back.
- A step that lights a target far below the fold no longer records it as under the tour bar on a slow machine: a smooth
  scroll still under way when the reveal's wait runs out now jumps to its end, and is judged there.
- A Back replay on a host whose pages reload is no longer stopped part-way, as derailed, when its rebuild of the start
  world lands on the first step's page.
- The prompt a browser Back raises gives the focus back to where it was when it closes. A derail is announced to screen
  readers, and when it takes the focus away the focus goes to "Back to the tour"; once recovered, to Next. The prompt's
  body is read with its title.
- With reduced motion, the press ring flashes rather than grows, and the cursor jumps rather than glides.
- SSSB's Claude Code plugin (`@sssb/create` pins it): `/sssb:new-tour` says what a "covered" miss names and that a
  spec pressing the browser's Back sees the tour's prompt, and `/sssb:new-notification-kind` says how a kind's link
  reaches the static demo's notification twins.
