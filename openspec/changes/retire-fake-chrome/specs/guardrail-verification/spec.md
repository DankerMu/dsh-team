## ADDED Requirements

### Requirement: Fake Chrome retires after test worker loss

The Chrome startup test executable MUST exit on bounded detection of its original parent disappearing, even before initialization, without signalling unrelated processes or masking normal launcher cleanup. The guardrail self-test MUST cover the generated fixture under its existing residue check.

#### Scenario: Worker exits with an active fake

- **WHEN** the worker disappears after a confirmed live fake launch without running cleanup
- **THEN** the fixture exits within the regression deadline and no process naming its private root remains

#### Scenario: Owner already gone at initialization

- **WHEN** the generated fake first executes after its original parent has disappeared
- **THEN** it does not treat the reaper as its parent to monitor and exits promptly

#### Scenario: Owner survives startup failure

- **WHEN** a Chrome startup error occurs while the worker is alive
- **THEN** the existing launcher shutdown assertions still prove child and listener retirement
