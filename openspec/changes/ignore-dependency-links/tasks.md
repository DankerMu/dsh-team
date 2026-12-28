## 1. Git discovery

- [ ] 1.1 Reproduce with the original ignore file in an isolated Git repository using three untracked directory links at the root, platform and platform/web. Expect check-ignore to miss all three and status and ls-files to list them.
- [ ] 1.2 Change only the root ignore rule. Repeat with the new file. For each link, git check-ignore -v must cite .gitignore. Neither git status --porcelain nor git ls-files -co --exclude-standard may include any of the three. A similarly named untracked sibling must stay visible.
- [ ] 1.3 Verify all three real directories in the current checkout are ignored and pnpm check exits 0.

## Risk packs

Selected project setup and discovery (1.1–1.2 exercise the exact guardrail copy input), compatibility (1.3 retains native directories).
File IO and overwrite excluded because Git only classifies paths. Do not touch existing links, link targets or fixture scripts.
No new forced-add protection, CLI, schemas, permissions, shared state, rollback, release, dependency or documentation changes.
