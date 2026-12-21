# The typed client is a recipe over a context, and its parity test runs the real route

2026-12-20 · `docs/recipes-from-adopters` · safeinsights/sssb#1150

- **Screens reach the client through React context, not props.** SSSB's own apps hand a card callbacks from its glue,
  and keep doing so. The recipe is for an app where many screens call one API, so it gives them one hook and each host
  one provider.
- **The parity test calls the real route over the simulated database**, standing in only for the session. A test that
  mocked the route's queries would prove the client's decoding and not that the two answer alike.
- **The recipe's code was run before it was written down**, in the showcase, with each implementation broken in turn:
  a twin that looks up before it authorizes, and a client that drops the body's `error`, each turned the test red.
  It is not kept in the tree, so nothing holds it to the route from here on.
- **The demo size advice is in the reference**, beside "Static demo parity", not in the guide: it is for a person
  deciding how to ship a demo, not a rule every change keeps.
- **The lite build overrides the preset's `resolve.alias` itself.** `staticDemoConfig`'s `alias` option is merged after
  `@`, so an `@/…` key passed there never matches (seen in a trial build of the starter). The option is for a workspace
  package and was left as it is.
