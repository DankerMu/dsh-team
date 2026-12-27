## Why

#909: a looser second reader admits arbitrary commands and silently drops incomplete records from the read-only host check.

## What Changes

Share the canonical resource journal grammar between cleanup and observation. Fail observation on invalid input.
Issue type: bugfix
Fixture level: expanded
Upstream suggested level: absent (file parser, shared command boundary)
Blast radius: custody and offline evidence, cleanup, audit and staged worker bundles
Selected risk packs: script entry, file IO, schema, auth, limits, errors, concurrency, compatibility, packaging, docs
Evidence floor: malformed and valid integration cases, static checks, real exact-head VPS run and post
