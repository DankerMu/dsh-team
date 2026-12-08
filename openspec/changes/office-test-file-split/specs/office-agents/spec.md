## ADDED Requirements

### Requirement: Office Agent verification files stay within the size gate by responsibility

The managed-policy scenario fixture, the managed-policy oracle cases and the office-writer oracle cases SHALL each be organised by responsibility, so that every file stays within the repository's file size gate with at least 100 effective lines of headroom. Each moved symbol SHALL have exactly one definition and no re-export. Splitting SHALL NOT drop, rename or alter any verification case or any generated container script.

#### Scenario: Split keeps every case and script

- **WHEN** one of these files is split by responsibility
- **THEN** the integration suite lists the same case titles as before, the generated container scripts are byte-identical, and every touched or new file has at most 700 effective lines
