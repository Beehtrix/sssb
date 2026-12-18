---
'@sssb/tools': patch
'@sssb/create': patch
---

### `sssb check-gitleaks` proves a value that spans lines, and checks its own cases file

**Kind.** scaffold

**Action.** optional

**What changed.** A finding that spans lines (`private-key`, from one key header to the next) can now be allowlisted
and proved:

- an anchored regex may write `\n`, `\r` and `\t`;
- a case's `line`, like its `allowed`, may span lines and may be a list of strings joined in order;
- the probe plants the first near-miss the case's rule still matches with no allowlist (a change to the rule's own text,
  `KEY-----`, proves nothing), and fails a case none of whose near-misses the rule matches, saying so;
- the check scans the committed `.gitleaks-probe.json` and fails it when it is itself a finding, naming the remedy.

The generated `.gitleaks.toml`'s comment says how to write such an entry.

**To adopt.** For such a value, write its regex with `\n` and give the case's `allowed` as a list of strings cut
between `-----` and `BEGIN`, so the cases file is not itself a finding:

```json
{
    "file": "src/catalog.json",
    "rule": "private-key",
    "allowed": ["-----", "BEGIN PRIVATE KEY----- …", "…"],
    "line": "{value}"
}
```

**Now deletable.** A case whose `line` adds a later key header so its near-miss meets the rule.
