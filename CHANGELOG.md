# Changelog

## 2.7.0 — 2026-12-07

First public source release. Earlier versions below document local development.

- Replace provider-specific replay archival defaults with explicit
  `replayUpstreamOrigins`. The default empty list preserves encrypted replay for
  every upstream, even when `foldCompletedReplay` is enabled. Configure the exact
  allowed HTTP(S) origins to opt in after upgrading.
- Expose and validate the origin list in the settings page, persist it in
  self-verifying managed modules, and migrate verified older setting shapes.
- Complete the installation, configuration, runtime lifecycle, troubleshooting,
  privacy, development and compatibility documentation.
- Make development scripts portable, opt into real-host tests explicitly, and
  add continuous integration for Node.js 22 and 24.

## 2.6.1 — 2026-12-07

- Saved volatile settings now synchronize the external exit immediately. Plugin
  and bundle disposal close the runtime gate, disable managed exits and reload bili.
- Both the main exit and the verified legacy coverage companion check the same
  leased gate on every request. Existing disabled companions remain disabled.
- Ownership tokens protect a replacement instance from stale cleanup. Profile
  checks prevent diagnostic profiles from controlling desktop's exit, and shared
  locks plus unique temporary files serialize config edits across instances.
- Reload failures keep the gate closed and retry independently of disk changes.
  The settings page distinguishes saved settings from confirmed runtime state.

## 2.6.0 — local development

- Count Responses reasoning-only and tool-only generations, including protected
  replay groups, rather than counting only assistant text messages.
- Add explicit `foldCompletedReplay`: archive visible text of completed old
  reasoning/tool turns, retaining the recent tail and the local session.
- Observe turn-limit failures below the proactive threshold in stream mode.
- Honor off placement and avoid stream folding ahead of an external compressor.
- Migrate verified older managed egress modules and refresh stale source.

## 2.5.1 — local development

- Carry the configured `foldAtUnits` threshold into managed egress modules.

## 2.5.0 — local development

### Added

- **The provider list is a picker again.** The page asks the host status route
  for `ctx.llm.listProviders()` and renders one checkbox per provider with its
  human name and id, a search box, a "selected only" filter, and the selected
  ids as removable chips. Nobody has to type a provider id to protect one. The
  manual entry field survives behind a disclosure for a provider the host cannot
  enumerate yet, and it rejects whitespace and URL schemes.
- The draft is validated before saving: `foldAtUnits` 8–95, `keepRecentUnits`
  0–500, `overhead` 0–1, `maxLimitRetries` 0–5, integers where the host expects
  integers. An out-of-range field disables Save and says why instead of writing
  a value the host would reject.

### Changed

- **The page uses the width it is given.** The form is a 900px column, not a
  stack of 180px inputs: numbers sit in a `auto-fit` grid, the provider list is
  a two-column grid in a scrollable box, the enable switch is its own boxed row,
  advanced switches live in a collapsed `<details>`, and the runtime panel is a
  fact grid instead of one label/value row per line. Save and "discard changes"
  sit together in an action bar with the unsaved/saved state beside them.

### Fixed

- Save is blocked while the manual provider field holds an un-added id, the
  draft reloads from the host on "discard changes", and a host revision that
  arrives mid-edit is reported as a conflict rather than silently overwritten.

## 2.4.1 — local development

### Fixed

- **The settings page rendered nothing at all.** `BundleConfig` gated its
  placeholder on `ready` alone, but `ready` says the host snapshot is usable,
  not that the component has copied it into `draft` — that copy happens in a
  `useEffect`, which React runs *after* the first commit. On the first ready
  render every field therefore read `draft[key]` with `draft === null` and threw
  `TypeError: Cannot read properties of null (reading 'enabled')`; the host's
  error boundary swallowed it, so the whole configuration section — form and
  status panel — disappeared instead of showing a message. `draft === null` now
  holds the same placeholder, so the first commit renders the loading hint, the
  effect fills `draft`, and the second render draws the form. The version
  constant had also drifted from the package version and is synced.

### Added

- `test/client-render.test.mjs`: a hook runtime with React's real commit
  ordering. The existing `client.test.mjs` stubs `useEffect`, which is why ten
  green tests never exercised the first-render path that fails in the field.

## 2.1.0 — local development

### Added

- **Automatic billion-context registration.** The egress placement only works once
  bili has an `egressTransforms` entry, and making the user find a settings page
  before the plugin does anything is how a correct install ends up silently inert.
  Registration is attempted at load when bili is running, our entry is absent or
  already ours, and no conflict exists. A conflict — a module we did not write, a
  foreign entry claiming our id, an unreadable file — is reported, never
  overwritten.
- **Settings row client**: a `plugins.row.config` contribution showing the live
  placement, compressor state and registration outcome beside the generated form.

### Fixed

- **Placement no longer strands a request.** Until a registration outcome is known,
  an `egress` decision falls back to the stream placement. The 2.0.0 behaviour —
  decide egress, never register, fold nothing — left requests completely unfolded.
- **A terminal turn cap is no longer retried.** A provider message counting its own
  replies (`reached N model turns` / `已回复 N 轮`) spends a request and returns the
  same verdict, so the ladder stops before the first retry.
- **Registration writes the module's own settings.** The generated module captures
  the two fields the transform reads; passing the full plugin settings made the
  byte-exact verification reject its own output (`module-source-invalid`).

---

## 2.0.0 — local development

A rewrite. v1 folded at `llm/stream`, which sits **before** an external
compressor and destroyed its block anchors; v2 folds at the end of whichever
pipeline is live.

### Why the rewrite

Folding before billion-context rewrote the content used to locate compression
anchors, which could bring previously compressed history back into outbound
requests. The new placement preserves that input until session processing ends.

### Added

- **Placement policy** (`policy.js`, `detect.js`): one decision per request.
  bili live → `egress`; otherwise `stream`; disabled → `off`. Forcing `stream`
  while bili is live is overridden, because that combination *is* the v1 failure.
- **Egress placement** (`placement/egress.js`): folds inside bili's
  `egressTransforms`, after all session processing and before re-sign. The
  inbound body is untouched, so no anchor is disturbed.
- **Byte guard**: a fold is refused when it grows the payload beyond `overhead`
  (default 2%). Measured with the same wire-cost yardstick on both sides.
- **Group binding** (`core/chains.js`): a turn is archived whole. On the
  responses wire `reasoning, message, function_call, function_call_output` carry
  one call id between them; folding part of it is what triggers
  `reasoning-pair-violated` on strict-echo upstreams.
- **Per-item opacity** instead of per-request bail-out: an item that cannot be
  expressed losslessly protects its own chain, not the whole request.
- **Anthropic adapter** alongside the responses and core ones.
- **Standalone egress bundle** (`scripts/bundle-egress.mjs`): bili loads egress
  modules with a bare `import()` whose failure is swallowed, so the transform
  ships as one self-contained file.
- **Diagnostics** (`diagnostics.js`): bounded, content-free records.

### Changed

- `units` are decided by an adapter-set `turn` flag, not inferred from `role`.
  A tool call is a block inside the assistant message on the core protocol but a
  separate item on the responses wire; counting by role counted it twice.
- Archive fragments carry a **compact rendering**, not the JSON of the original
  items. The JSON envelope was paid once per item and again as escaped quotes,
  which is why v1 grew the payload while shrinking the turn count.
- The explanatory note is carried by the first fragment only.

### Removed

- Provider selection. Placement is derived from what is live, so an
  unconfigured install is correct by default.
- `adapterMode` / `integrationMode` / `directProviders`. The compressor matrix
  is detected, not declared.
- `history.js`. It operated on core messages at the wrong pipeline position.
