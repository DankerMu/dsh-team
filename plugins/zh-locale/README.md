# Managed Chinese Web composition

This dependency-free plugin targets **DSH npm 0.2.1-rc.2**. `client.js` is
its delivered classic-script artifact, not generated output. It calls the
released public `ctx.locale.setLocale('zh')` once on every plugin load. It does
not use native transport/locale globals, impersonate localhost, alter DSH,
hide DOM, or intercept onboarding.

`cordis.patch.yml` is the canonical composition patch: insert this plugin and
disable **only** `ui-settings-models`. That removes the personal provider/key
settings page and its Preview Notice/API-key onboarding. General settings,
model execution, `ui-model-selection`, the composer model seat, and `/model`
remain in the roster. This is not a replacement model provider.

## Delivery

The package declares the released compatibility field `engines.dsh`
(`>=0.2.1-rc.2 <0.3.0`) and no `@deepseek-ai/dsh` peer. DSH's loader decides that
range with its own `semver`, prereleases included; an unmet range skips a bundle
or disables a profile plugin row with a stderr diagnostic while the command still
exits 0. The user-image build therefore applies the same decision to every
delivered plugin and fails on a mismatch, and the composition probe pins the exact
`dsh --version`; do not apply an `allow-version` exemption.

The user-image Dockerfile keeps `images/dsh-user` as its primary build context and
requires BuildKit named contexts `zh-locale=<repo>/plugins/zh-locale`,
`permission-tiers=<repo>/plugins/permission-tiers`,
`office-agents=<repo>/plugins/office-agents`,
`platform-nav=<repo>/plugins/platform-nav`,
`knowledge-base=<repo>/plugins/knowledge-base`, and
`office-hints=<repo>/plugins/office-hints`. The image retains its pinned base's
official Debian ordinary and security sources without an auxiliary source-rewrite
context. The image
copies only `package.json`, `index.js`, `client.js`, and `cordis.patch.yml` from that
context to the canonical root-owned, mode `0444` copy `/opt/dsh-team/zh-locale/`. It
initializes the released Web profile with the boot-free
`dsh --profile web --dump-default-config` command, then
`catalog-check.mjs register` copies it, like every catalog entry, to
`$DSH_HOME/profiles/web/node_modules/@dsh-team/zh-locale/` (uid1001, files `0644`) and
records `"@dsh-team/zh-locale": "file:/opt/dsh-team/zh-locale"` in the profile
`dependencies`, the form the released plugin page lists as installed; it stays out of
`dsh.profile.bundles`, so its card starts disabled. There is no runtime installer. The
image snapshots the whole `profiles/` tree at `/opt/dsh-team/profile-seed/`, with
root-owned read-only seed contents and protected replacement parents, while live
profiles, including this registration copy, remain writable by uid1001. Docker fills
only an empty home volume from the image, so a home volume created by an earlier image
lists the plugin only after an administrator reset restores the profile from the seed.

Artifact delivery does **not** activate this plugin or modify the profile's user
patch. Managed-config generation remains a separate task and will apply the
canonical patch after the Web bundle through a managed overlay (e.g. `--patch`).
The composition probe copies the same four artifacts into its own disposable
profile and applies that patch explicitly. Do not copy probe-created Session or
workspace-registration state as an image seed. The importable ESM host half uses
the released pure-UI `apply` convention, without host-side behavior; browser
behavior is implemented exclusively by the client artifact. No package manager,
registry, build, or third-party dependency is needed at runtime.

## Parent verification commands (giap-vps)

Use the trusted Linux amd64 nonroot giap-vps lane with the local default Docker
daemon, ordinary UID mapping and isolated IPv4 bridge gateway-mode support.
Leave `DOCKER_HOST` and `DOCKER_CONTEXT` unset; root provisioning rejects daemon
overrides rather than silently selecting a different context.
`CHROME_BIN` must point to the executable in the complete pinned CfT
`chrome-headless-shell-linux64` distribution (version: `scripts/README.md`);
no PATH search, arbitrary-browser substitute, rootless/userns or silent native
fallback.
The root commands below provision/qualify the verification-only Node24 image
with open-licensed Debian CJK fonts and a readonly browser distribution mount.
They do not modify production images, mount host fonts/libraries or alter host
network/security policy.

```sh
pnpm probe:first-run
PROBE_COMPOSITION_FAULT=missing-plugin pnpm probe:first-run
PROBE_COMPOSITION_FAULT=wrong-plugin pnpm probe:first-run
PROBE_COMPOSITION_FAULT=reenabled-notice pnpm probe:first-run
```

Chrome naturally reports online on its own stable internal/isolated bridge,
with no IPv4 default route/gateway or non-loopback IPv6 interface. Raw owned
Unix-socket relays retain the original application/CDP loopback ports and
URL/authority/cookie behavior. The real driver/platform endpoint stays on the
host; no browser online override, notification-disabling workaround or retry
is used. The host link-local IPv6 positive control waits for usable DAD state
and connects once within the same five-second budget.

The command prints the private `<tmpdir>/dsh-browser-command-*` invocation
location: `runtime.json` holds qualified identities, and
`qualification.failure.json` holds bounded closed failure phases/codes/causes.
Each launch also has `chrome.receipt.json` outside its writable profile and an
outer `<nonce>.launch.json` pointer. Cleanup/rescue uses these ownership receipts,
not PID-only files, and retires the container before its empty network. Retain
private paths on cleanup refusal. Native process/CDP integration and
Playwright platform UI (`pnpm test:ui`) are separate lanes, not isolation proof.
`--help` prints usage only and does not provision/qualify this runtime.

To exercise preservation in the same owned instance **before cleanup**:

```sh
PROBE_COMPOSITION_EXTRA_PATCH=/absolute/non-secret-two-model-fixture.yml \
  PROBE_COMPOSITION_PRESERVE_MODELS='Fixture A,Fixture B' pnpm probe:first-run
```

Use the two actual display names declared by the fixture. This opt-in mode runs
only after both initial entry and refresh are accepted. It opens General,
verifies the language/version content, lists both models, selects each, verifies
the trigger and `aria-checked` state, records a preservation screenshot, rejects
new console errors or prompt requests, and only then permits normal cleanup.
The default matrix still closes all instances; it does not leave a browser for
manual inspection.

The original baseline/overlay/preseed/CLI/combined observations remain separate.
Composition receives only the discovered workspace storage and the delivered
package bytes in its fresh profile. Artifact SHA256 identities are retained in
`composition-artifacts.json`. Its overlay appends the canonical patch verbatim,
without the ineffective server locale/acknowledgement settings. An optional
`PROBE_COMPOSITION_EXTRA_PATCH=/absolute/non-secret-fixture.yml` appends an
explicit trial-only patch after the canonical patch, for configured-model UI
preservation checks; it cannot change the expected roster.

The browser's **delivered** `__DSH_BOOT__` graph must equal the independently
observed baseline roster minus `@deepseek-ai/dsh-client-ui-settings-models` plus
`@dsh-team/zh-locale`. It must retain General settings and model selection.
Malformed/unknown/mismatched rosters fail, rather than interpreting an absent
WelcomeNoticeStore as acknowledgement. Readiness also requires actually rendered
and usable session/settings controls, workspace selection, and an editable
composer. Chinese controls, no Notice, marker type/clear, host `/data/work`
binding, and zero new console errors are checked. A real `Page.reload` repeats
the same acceptance on a new document without seeding browser storage or
clicking settings/dismissal/setup UI. `accept.json` contains both entry results;
`composition-homepage.png` and `composition-homepage-reload.png` are retained.

Expected counterexamples:

- `missing-plugin`: no package bytes are installed. The pinned release still
  launches; the probe rejects the delivered roster with
  `stage=composition error=roster-mismatch` (nonzero, harness-inconclusive).
  Production wiring must verify registration/roster rather than assuming that
  a missing overlay-inserted plugin makes DSH fail at launch.
- `wrong-plugin`: disposable client bytes register a different loader id while
  the manifest still advertises the expected package; registration/activation,
  console, or rendered-readiness checks must reject it (nonzero). A plausible
  boot roster alone cannot pass.
- `reenabled-notice`: a subsequent patch reenables the original row; the
  delivered roster fails with `stage=composition error=roster-mismatch` before
  any absence/acknowledgement verdict (nonzero).
- A delayed session/settings render times out; missing/malformed baseline or
  delivered graph, copy failures, and pin mismatch are harness-inconclusive,
  not a successful recipe. Any earlier trial's harness error takes precedence
  over a later successful composition.

## General and model-selection preservation seam

The opt-in mode above exercises these **after** first-entry and reload acceptance,
on the same disposable composition instance configured with two non-secret models.
Reuse the existing `llm-pi-ai.config.providers.intranet` plus `agent-default-model` overlay shape
from `verify/phase0/managed.patch.yml`. Models must come from the real configured
catalog; do not submit a model prompt, fabricate execution, or install a
fallback provider. The first-run matrix itself intentionally remains key-free.

Packed 0.2.1-rc.2 UI selectors:

1. Open the account menu `[data-slot="settings.launcher"] button[aria-haspopup="menu"][aria-label="账号菜单"]`
   (English: `Account menu`), then click its menu item `设置` (`Settings`). The
   account menu comes from `dsh-client-ui-settings-account`, which fills the
   `settings.launcher` slot; a plain `button[aria-label="设置"]` (`Settings`)
   appears only as that slot's empty fallback. The selectors live in
   `scripts/probe-first-run-composition.mjs` (`ACCOUNT_MENU_TRIGGER`,
   `ACCOUNT_MENU_SETTINGS_LABELS`, `SETTINGS_BUTTON`). The actual settings
   dialog is `[role="dialog"][data-shortcut-modal="settings"]`.
2. Click its `nav button` whose normalized text is `通用设置` (`General`), then
   assert `aria-current="true"` and visible `[data-slot="settings.general.item"]`
   content, including the language row (`语言`) and current-version row.
   Close via the dialog button with accessible text `关闭` (`Close`), or Escape.
3. Open `button[aria-label^="选择模型"]` (unselected:
   `button[aria-label="请选择模型"]`; English: `button[aria-label^="Select model"]`).
   Wait until loading has completed; the trigger's loading label is
   `正在加载模型…` (`Loading models…`), not readiness.
4. In `[aria-label="模型与推理等级"]` (`Model and reasoning effort`), click the
   root `button[role="menuitem"]` containing `模型` (`Model`). The model list is
   `[role="menu"][aria-label="模型"]` (`Model`). Its model choices are
   `button[role="menuitemradio"][title="<configured model display name>"]`.
5. Assert that both configured names are listed. Select each in turn; wait for
   the trigger caption/aria-label to name the selection, reopen/drill, and assert
   that option has `aria-checked="true"`. Capture screenshots and new console
   errors. No Send/Enter-in-composer action is part of this check.

The real UI obtains its catalog via `remote.session.modelCatalog()` and selects
via `remote.session.selectModel({sessionId, provider, model})` (packed
`ui-model-selection/lib/client.js`). Observe those real successful responses and
model-selection projection changes if needed; API-only selection is not proof
that the composer control works. Assert no `/api/session/prompt` request occurs.
The parent owns this independent UI exercise and the API three-cycle regression.

## Verification contract

Use the root first-run probe with DSH0.2.1-rc.2, Node24.13.1 and pinned CfT156.
Require both fresh non-loopback entry and reload: readable Chinese controls,
no Notice, successful marker type/clear and zero console errors. The optional
configured-model exercise must retain General settings and select both fixture
models without a prompt request. All three documented composition faults must
return harness-inconclusive rather than success. Retain actual screenshots and
bounded failure evidence; diagnostic success is not final full-suite evidence
or production-image population/Ubuntu22.04 qualification.
The package has no branching application logic to unit-test without mock-wiring;
the real pinned browser/probe boundary is the verification oracle. The existing
JS lint and dependency checks include `plugins/`, with browser globals declared
for the classic artifact. The canonical JS entries use `@ts-check`; the existing
root TypeScript command also checks them in an isolated strict checked-JS project,
using a narrow structural declaration of the packed public loader/locale interfaces.
No new coverage exclusion, dependency,
workspace, compiler bypass, or unexecuted unit-test project is introduced.
