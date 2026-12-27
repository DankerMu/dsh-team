## ADDED Requirements

### Requirement: Read-only observation uses the cleanup journal grammar

The VPS fence SHALL validate registered targets with the same bounded grammar as cleanup. It SHALL dispatch only container, image, volume or network inspection with an explicit option terminator and validated reference. Invalid records SHALL prevent acceptance without requesting Docker operations for those records.

#### Scenario: Mixed valid and invalid targets

- **WHEN** a bounded journal has valid rows before and after malformed or incomplete rows
- **THEN** valid unique targets are inspected and invalid rows are excluded from targets
- **AND** registeredPresent records journal malformation and the registered-targets fence fails

#### Scenario: Oversized journal

- **WHEN** an input exceeds 1,048,576 bytes
- **THEN** the fence reports a malformed journal without inspecting its entries and the cleanup reader rejects the file

#### Scenario: Valid targets

- **WHEN** a valid resource appears more than once in the supplied journals
- **THEN** one scoped inspection is made for that kind and name, preserving canonical image references and exact absent-resource rules

#### Scenario: Offline Compose observation

- **WHEN** the offline installer registers the three fixed containers and matching project default network by their sole Compose project label
- **THEN** offline observation inspects those targets while rejecting malformed projects, label sets and mismatched targets
- **AND** the cleanup and ordinary fence readers do not accept this offline-only ownership form
