## ADDED Requirements

### Requirement: Git discovery excludes dependency links from guardrail inputs

The repository ignore rules SHALL exclude untracked entries named exactly `node_modules` at every depth, including directories and symbolic links, from ordinary Git status and the guardrail copy inventory.

#### Scenario: Dependency paths in a development checkout

- **WHEN** the root, `platform` and `platform/web` contain untracked `node_modules` directories or directory links
- **THEN** `git check-ignore -v` attributes each exclusion to the repository ignore file, `git status --porcelain` and `git ls-files -co --exclude-standard` omit all three paths, and a sibling named `node_modules-extra` remains visible
