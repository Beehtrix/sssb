---
'@sssb/kit': patch
'@sssb/create': patch
---

### A Back replay through a link ends on a server host, and the tour bar says while the tour is moving the page

**Kind.** seam

**Action.** optional

**What changed.**

On a host whose world outlives a reload (a server host), a Back replay of a step whose script presses a link to another document now ends. Before, the replay stopped itself inside the press, before the press was recorded. Each page the link loaded then ran the step's script again from the top and pressed the link again, so the page reloaded for ever under the veil.

The tour bar (`data-testid="tour-bar"`) now carries `data-driving="true"` whenever the tour is moving the page:

- while a step waits for its light;
- while the step's script runs;
- while Next's advance runs;
- while Back replays.

The attribute is absent otherwise.

Three smaller fixes:

- A route change the app makes late, during a step's wait for its light, now counts as the tour's own and no longer derails it. This holds in a browser with the Navigation API. Without it, the location poll is the only guard, and such a move still derails.
- On a host whose world outlives a reload, a page that the browser's Back or Forward brings back from its back-forward cache now takes the tour up even if the page was left before the tour started.
- A step whose press loads another page after a delay, landing after the step's script has ended (a redirect after a form's submit, or an app's own assign after a click), now carries on on that page instead of coming up derailed. This holds in a browser with the Navigation API.

**To adopt.**

Nothing is needed. An app's own end-to-end specs can wait for the tour to come to rest before they act on the page or read a step's misses:

```ts
await expect(page.getByTestId('tour-bar')).not.toHaveAttribute('data-driving', /.*/)
```

This is useful, for example, before a click that a step's script could scroll away, or before reading `data-step-misses` for the step's own script. It replaces a retry around such a click.

**Now deletable.**

A spec's `toPass` retry or fixed sleep that waits for a tour step's script to finish before clicking or reading the bar.
