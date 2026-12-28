## Why

#912 reports that Git lists dependency links as untracked files. They can enter a normal commit or the guardrail fixture before its own links are created.

## What Changes

- Match the exact basename `node_modules` in the repository ignore file at any depth. Leave fixture assembly, forced staging and existing links alone.

## Capabilities

### Modified Capabilities

- `guardrail-verification` excludes local dependencies from the working tree inventory.

## Impact

Issue type: bugfix
Fixture level: compact
Upstream suggested level: absent
Blast radius: Git discovery in developer checkouts and the guardrail copy list
Selected risk packs: project setup, discovery, compatibility
Evidence floor: real Git before and after, ordinary checkout and pnpm check
Design omitted for this isolated ignore pattern. No file operations or executable configuration change.
