---
'@sssb/cdk': patch
'@sssb/create': patch
---

### A synth prints no bundle summary, and a generated workspace's jscpd names its clones without printing them

**Kind.** scaffold

**Action.** optional

**What changed.** `SssbApp` bundles the migrator with esbuild's log level at `warning`, so a synth no longer prints the
bundle's path, size and time; esbuild's warnings and errors still print, and CDK's own "Bundling asset" line is
unchanged. The scheduled tick's Lambda writes its log through a `log` its `tick` and `handler` take (the runtime's
`console.log` unless a test passes another), with the same lines as before. A workspace `pnpm create @sssb` writes
from now on has `"reporters": ["console"]` in `.jscpd.json`: jscpd names each clone's two places and the summary, and no
longer prints both copies' code on every run, passing or not.

**To adopt.** Nothing is needed. For the shorter jscpd report in an existing workspace, set `"reporters": ["console"]`
in its `.jscpd.json`; `pnpm exec jscpd -r consoleFull` still prints the clones' code when you want it.
