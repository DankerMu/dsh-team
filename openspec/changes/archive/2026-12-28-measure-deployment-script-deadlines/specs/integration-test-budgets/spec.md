## ADDED Requirements

### Requirement: Deployment script tests identify measured budget exhaustion

The import and Document Server network integration tests SHALL use explicit locally measured budgets with cleanup margin, preserving all script assertions and the separate TERM exit window. Timeout failures SHALL identify the test, phase and elapsed time.

#### Scenario: Import child exceeds its budget

- **WHEN** an import invocation stalls
- **THEN** execution is bounded and the failing case identifies import and elapsed time before the runner limit

#### Scenario: Holder stalls

- **WHEN** the network script misses readiness or does not exit after TERM
- **THEN** diagnostics identify the corresponding phase and elapsed time after cleanup without consuming the TERM window during readiness

#### Scenario: Ordinary rejection

- **WHEN** either script exits with a tested failure inside its phase budget
- **THEN** the original status, side effects and diagnostic assertions still run

#### Scenario: A deployment case reverts to the default timeout

- **WHEN** an import or network test omits its explicit case budget on an it or it.each case
- **THEN** lint rejects the omission without changing the integration runner defaults
