# Changelog

## sdk-v0.5.6

[compare changes](https://github.com/Ripwords/ReproJs/compare/sdk-v0.5.5...sdk-v0.5.6)

### 🚀 Enhancements

- **api:** Per-project stats endpoint for the projects grid ([01757bf](https://github.com/Ripwords/ReproJs/commit/01757bf))
- **api:** Thread endpoint for reports sharing a GitHub issue ([cd536b6](https://github.com/Ripwords/ReproJs/commit/cd536b6))

### 🩹 Fixes

- **sdk:** Close masking gaps, keep replays playable and stop duplicate reports ([19d24b2](https://github.com/Ripwords/ReproJs/commit/19d24b2))

### ❤️ Contributors

- JJ ([@Ripwords](https://github.com/Ripwords))

## sdk-v0.5.5

[compare changes](https://github.com/Ripwords/ReproJs/compare/sdk-v0.5.4...sdk-v0.5.5)

### 🩹 Fixes

- **ui:** Stop the network collector from buffering streaming response bodies ([172f40f](https://github.com/Ripwords/ReproJs/commit/172f40f))

### ✅ Tests

- **ui:** Wait for the gallery sheet instead of a fixed delay ([704ead0](https://github.com/Ripwords/ReproJs/commit/704ead0))

### ❤️ Contributors

- JJ ([@Ripwords](https://github.com/Ripwords))

## sdk-v0.5.4

[compare changes](https://github.com/Ripwords/ReproJs/compare/sdk-v0.5.3...sdk-v0.5.4)

### 🚀 Enhancements

- **dashboard:** Surface per-report GitHub sync failures with retry and an app-not-configured state ([e92312a](https://github.com/Ripwords/ReproJs/commit/e92312a))
- **shared:** Contract for attaching reports to existing GitHub issues ([14ca03f](https://github.com/Ripwords/ReproJs/commit/14ca03f))
- **ui:** Optional related GitHub issue field in the reporter ([f3a6fdd](https://github.com/Ripwords/ReproJs/commit/f3a6fdd))
- **sdk:** Fields.relatedIssue init option ([cb00e71](https://github.com/Ripwords/ReproJs/commit/cb00e71))

### 🩹 Fixes

- **ui:** Keep log buffers until the report upload succeeds ([2353081](https://github.com/Ripwords/ReproJs/commit/2353081))
- **ui:** Surface submit failures instead of spinning forever ([4d26f1c](https://github.com/Ripwords/ReproJs/commit/4d26f1c))
- **recorder:** Skip replay gzip when CompressionStream is unavailable ([c3c1759](https://github.com/Ripwords/ReproJs/commit/c3c1759))
- **core:** Fall back to AbortController when AbortSignal.timeout is missing ([0c7d19c](https://github.com/Ripwords/ReproJs/commit/0c7d19c))
- **core:** Scale the intake upload timeout with payload size ([535bbd2](https://github.com/Ripwords/ReproJs/commit/535bbd2))
- **ui:** Keep the widget open when a screenshot cannot be taken ([6b18a28](https://github.com/Ripwords/ReproJs/commit/6b18a28))
- **core:** Defer init() until <body> exists and start collectors only after mount ([8ad9cab](https://github.com/Ripwords/ReproJs/commit/8ad9cab))
- **ui:** Survive a failed gallery write instead of stranding the outcome bar ([3925009](https://github.com/Ripwords/ReproJs/commit/3925009))
- **ui:** Read captured response bodies in the background ([8b14745](https://github.com/Ripwords/ReproJs/commit/8b14745))
- **ui:** Restore the host's previous body overflow when the reporter closes ([0eebe7a](https://github.com/Ripwords/ReproJs/commit/0eebe7a))
- **sdk:** Surface annotation flatten failures and cap the DOM-capture canvas size ([b088548](https://github.com/Ripwords/ReproJs/commit/b088548))
- **recorder:** Never evict the newest FullSnapshot + Meta pair from the buffer ([3b5a7da](https://github.com/Ripwords/ReproJs/commit/3b5a7da))
- **ui:** Show the minted share link when the clipboard write fails ([28f03b9](https://github.com/Ripwords/ReproJs/commit/28f03b9))
- **ui:** Clear the post-success auto-close timer on unmount ([02d39b4](https://github.com/Ripwords/ReproJs/commit/02d39b4))
- **ui:** Explain a second attachShadow on #repro-host instead of throwing a bare NotSupportedError ([4469175](https://github.com/Ripwords/ReproJs/commit/4469175))
- **core:** Match alt-combo hotkeys on event.code when the key becomes a symbol ([c4f5698](https://github.com/Ripwords/ReproJs/commit/c4f5698))
- **ui:** Only restore fetch on stop() if our wrapper is still installed ([d692807](https://github.com/Ripwords/ReproJs/commit/d692807))
- **projects:** Store and compare allowed origins in canonical form ([6950f1c](https://github.com/Ripwords/ReproJs/commit/6950f1c))

### ❤️ Contributors

- JJ ([@Ripwords](https://github.com/Ripwords))

## sdk-v0.5.3

[compare changes](https://github.com/Ripwords/ReproJs/compare/sdk-v0.5.2...sdk-v0.5.3)

### 🚀 Enhancements

- **expo:** Select and drag placed annotations ([f9f8572](https://github.com/Ripwords/ReproJs/commit/f9f8572))

### ❤️ Contributors

- JJ ([@Ripwords](https://github.com/Ripwords))

## sdk-v0.5.2

[compare changes](https://github.com/Ripwords/ReproJs/compare/sdk-v0.5.1...sdk-v0.5.2)

### 🚀 Enhancements

- **ui:** Make the gallery opt-in and keep it out of the report wizard ([1254d9b](https://github.com/Ripwords/ReproJs/commit/1254d9b))

### 🩹 Fixes

- **ui:** Clear annotations before each capture ([fd5e6f7](https://github.com/Ripwords/ReproJs/commit/fd5e6f7))

### ✅ Tests

- **ui:** Walk the tree instead of querySelectorAll in mount tests ([b684807](https://github.com/Ripwords/ReproJs/commit/b684807))

### ❤️ Contributors

- JJ ([@Ripwords](https://github.com/Ripwords))

## sdk-v0.5.1

[compare changes](https://github.com/Ripwords/ReproJs/compare/sdk-v0.5.0...sdk-v0.5.1)

### 🩹 Fixes

- **core:** Keep fixed and sticky elements in scrolled DOM screenshots ([9ce5d94](https://github.com/Ripwords/ReproJs/commit/9ce5d94))
- **core:** Pin sticky cells in sideways-scrolled boxes without spilling ([0fdce3c](https://github.com/Ripwords/ReproJs/commit/0fdce3c))

### ❤️ Contributors

- JJ <teohjjteoh@gmail.com>

## sdk-v0.5.0

[compare changes](https://github.com/Ripwords/ReproJs/compare/sdk-v0.4.2...sdk-v0.5.0)

### 🚀 Enhancements

- **shared:** Media attachment kind, media-meta contract, share-link DTOs ([128ad93](https://github.com/Ripwords/ReproJs/commit/128ad93))
- **sdk-utils:** Shared formatBytes and media selection limits ([6e5eb6e](https://github.com/Ripwords/ReproJs/commit/6e5eb6e))
- **core:** Screen recording session with auto-stop, cancel and snapshot ([da08221](https://github.com/Ripwords/ReproJs/commit/da08221))
- **ui:** IndexedDB gallery store with quota eviction and thumbnail helper ([793ec71](https://github.com/Ripwords/ReproJs/commit/793ec71))
- **ui:** Recording control bar, metadata trim screen and outcome bar ([906d77c](https://github.com/Ripwords/ReproJs/commit/906d77c))
- **ui:** Launcher menu, capture flow with outcome bar, gallery view ([917e7b0](https://github.com/Ripwords/ReproJs/commit/917e7b0))
- **ui:** Two-step report wizard fed by the gallery media picker ([d3592c2](https://github.com/Ripwords/ReproJs/commit/d3592c2))
- **sdk:** 3-mode launcher menu, recording flow wiring, media intake parts and open-menu hotkey ([7011629](https://github.com/Ripwords/ReproJs/commit/7011629))
- **sdk:** Mint share links from the gallery with graceful old-server fallback ([1ab1bcb](https://github.com/Ripwords/ReproJs/commit/1ab1bcb))

### 🩹 Fixes

- **changelog:** Restore history eroded by the path filter ([a0a5b91](https://github.com/Ripwords/ReproJs/commit/a0a5b91))
- **core:** Fix first-termination-trigger race in screen recorder ([dbc6406](https://github.com/Ripwords/ReproJs/commit/dbc6406))
- **ui:** Prune stale preselected media ids from the report wizard ([80879c0](https://github.com/Ripwords/ReproJs/commit/80879c0))
- **ui:** Release recording stream and listeners on widget unmount ([e14767c](https://github.com/Ripwords/ReproJs/commit/e14767c))
- **ui:** Re-mint expired share links instead of copying dead URLs ([cc39d2d](https://github.com/Ripwords/ReproJs/commit/cc39d2d))
- **sdk:** Report container mime from screen recordings ([48ed3e9](https://github.com/Ripwords/ReproJs/commit/48ed3e9))
- Close media validation and widget re-entry gaps from final review ([1c1c1cf](https://github.com/Ripwords/ReproJs/commit/1c1c1cf))
- **expo:** Serialize console args to strings so intake stops rejecting reports ([fc639e8](https://github.com/Ripwords/ReproJs/commit/fc639e8))
- **intake:** Keep the report when the logs part is invalid ([1433286](https://github.com/Ripwords/ReproJs/commit/1433286))
- **sdk-utils:** Make the JWT redactor linear on adversarial input ([3ac6637](https://github.com/Ripwords/ReproJs/commit/3ac6637))
- **core:** Capture the scrolled viewport in DOM screenshots ([5723b71](https://github.com/Ripwords/ReproJs/commit/5723b71))

### 💅 Refactors

- **dashboard:** Take API response types from @reprojs/shared ([06b0750](https://github.com/Ripwords/ReproJs/commit/06b0750))

### ✅ Tests

- **ui:** Cover trim-screen CSP fallback and objectURL revoke ([eba439b](https://github.com/Ripwords/ReproJs/commit/eba439b))

### ❤️ Contributors

- JJ <teohjjteoh@gmail.com>
- Ainmutaqorrobin <ainmutaqorrobin@gmail.com>

## sdk-v0.4.2

[compare changes](https://github.com/Ripwords/ReproJs/compare/sdk-v0.4.1...sdk-v0.4.2)

### 🩹 Fixes

- **sdk-ui:** Decode screenshots via createImageBitmap so host CSPs can't block capture ([00c23a6](https://github.com/Ripwords/ReproJs/commit/00c23a6))

### ✅ Tests

- **sdk-ui:** Add a strict-CSP route to the demo playground ([b57883a](https://github.com/Ripwords/ReproJs/commit/b57883a))

### ❤️ Contributors

- JJ <teohjjteoh@gmail.com>

## sdk-v0.4.1

[compare changes](https://github.com/Ripwords/ReproJs/compare/sdk-v0.4.0...sdk-v0.4.1)

### 🚀 Enhancements

- **shared:** Add volume series to AdminOverviewDTO ([c0e3a70](https://github.com/Ripwords/ReproJs/commit/c0e3a70))

### 🩹 Fixes

- **release:** Scope each package's CHANGELOG to its own paths ([b1bb22c](https://github.com/Ripwords/ReproJs/commit/b1bb22c))
- **sdk-ui:** Stop annotation shortcuts firing while typing text labels ([4ff661f](https://github.com/Ripwords/ReproJs/commit/4ff661f))

### 💅 Refactors

- **comments:** Move CreateCommentBody schema to @reprojs/shared ([0d14acd](https://github.com/Ripwords/ReproJs/commit/0d14acd))

### ❤️ Contributors

- JJ <teohjjteoh@gmail.com>

## sdk-v0.4.0

[compare changes](https://github.com/Ripwords/ReproJs/compare/sdk-v0.3.0...sdk-v0.4.0)

### 🚀 Enhancements

- **shared:** Add AdminOverviewDTO for admin overview dashboard ([f76efdb](https://github.com/Ripwords/ReproJs/commit/f76efdb))
- **shared:** Add 'manager' to ProjectRole enum ([2996a41](https://github.com/Ripwords/ReproJs/commit/2996a41))
- **shared:** Add source discriminator and mobile device fields to ReportContext/SystemInfo ([2f6effc](https://github.com/Ripwords/ReproJs/commit/2f6effc))
- **shared:** Add source and devicePlatform to ReportSummaryDTO ([95ed429](https://github.com/Ripwords/ReproJs/commit/95ed429))
- **expo:** Config normalizer and internal context shape ([50e2018](https://github.com/Ripwords/ReproJs/commit/50e2018))
- **shared:** ReportSummaryDTO.assignees (array); TriagePatchInput.assigneeIds ([572ae66](https://github.com/Ripwords/ReproJs/commit/572ae66))
- **shared:** Add milestone + githubAssigneeLogins to reports DTOs ([4c64078](https://github.com/Ripwords/ReproJs/commit/4c64078))
- **integrations:** PushOnEdit UI toggle for GitHub integration ([dfd32b2](https://github.com/Ripwords/ReproJs/commit/dfd32b2))
- **integration-api:** Expose autoCreateOnIntake toggle ([1574a7d](https://github.com/Ripwords/ReproJs/commit/1574a7d))
- **shared:** Comment DTOs ([2485a18](https://github.com/Ripwords/ReproJs/commit/2485a18))
- **github:** Create custom labels in linked repo from the picker ([18ad810](https://github.com/Ripwords/ReproJs/commit/18ad810))
- **sdk-utils:** Add canonical theme tokens shared by web and expo SDKs ([989d8e3](https://github.com/Ripwords/ReproJs/commit/989d8e3))
- **sdk-utils:** Add Attachment shape and validateAttachments helper ([a6c8159](https://github.com/Ripwords/ReproJs/commit/a6c8159))
- **ui:** Add themeToCssVars helper that emits flame/mist tokens as CSS vars ([1a2e692](https://github.com/Ripwords/ReproJs/commit/1a2e692))
- **ui:** Inject flame/mist CSS vars into shadow root at mount ([91a883b](https://github.com/Ripwords/ReproJs/commit/91a883b))
- **ui:** Add PrimaryButton, SecondaryButton, FieldLabel, StepIndicator, WizardHeader ([61404b5](https://github.com/Ripwords/ReproJs/commit/61404b5))
- **ui:** Add StepDetails (replaces step-describe in 3-step wizard) ([1077c55](https://github.com/Ripwords/ReproJs/commit/1077c55))
- **ui:** Add StepReview with 'Included in this report' summary ([da15040](https://github.com/Ripwords/ReproJs/commit/da15040))
- **ui:** Replace 2-step wizard with annotate → details → review flow ([25c916f](https://github.com/Ripwords/ReproJs/commit/25c916f))
- **ui:** Add AttachmentList with hybrid thumbnail + chip rendering ([b8070d6](https://github.com/Ripwords/ReproJs/commit/b8070d6))
- **sdk-web:** Add user attachments end-to-end ([46af0bb](https://github.com/Ripwords/ReproJs/commit/46af0bb))
- **shared:** Add user-file kind and filename field to AttachmentDTO ([dd715e5](https://github.com/Ripwords/ReproJs/commit/dd715e5))
- **ui:** Side-by-side details layout + paste-to-attach screenshots ([4452729](https://github.com/Ripwords/ReproJs/commit/4452729))
- **ui:** Inflight toast + clamav scan visibility ([23b9349](https://github.com/Ripwords/ReproJs/commit/23b9349))
- **dashboard:** Show clamav scan report on user-file attachments ([368d63b](https://github.com/Ripwords/ReproJs/commit/368d63b))
- **expo:** Pick attachments from Photos / Files / Clipboard ([0cc0bf5](https://github.com/Ripwords/ReproJs/commit/0cc0bf5))

### 🩹 Fixes

- **docs:** Update URLs after repo rename to ReproJs ([ee6ff03](https://github.com/Ripwords/ReproJs/commit/ee6ff03))
- **sdk-utils:** Hermes-safe newShapeId — fall back when crypto.randomUUID missing ([a3c218b](https://github.com/Ripwords/ReproJs/commit/a3c218b))
- **github:** Subscribe to issue_comment/label/milestone/member events + activity feed tag rendering ([40e160c](https://github.com/Ripwords/ReproJs/commit/40e160c))

### 💅 Refactors

- **sdk-utils:** Extract ring-buffer from @reprojs/ui ([998a4e1](https://github.com/Ripwords/ReproJs/commit/998a4e1))
- **sdk-utils:** Extract redact from @reprojs/ui ([0b1406b](https://github.com/Ripwords/ReproJs/commit/0b1406b))
- **sdk-utils:** Extract breadcrumbs from @reprojs/ui ([eceb072](https://github.com/Ripwords/ReproJs/commit/eceb072))
- **sdk-utils:** Extract annotation tool geometry from @reprojs/ui ([bac4449](https://github.com/Ripwords/ReproJs/commit/bac4449))
- **dev:** Move hardcoded tunnel host + demo endpoint out of tracked files ([17ae31c](https://github.com/Ripwords/ReproJs/commit/17ae31c))
- **assignees:** Github-only, drop dashboard-user linking ([557d2d6](https://github.com/Ripwords/ReproJs/commit/557d2d6))
- **ui:** Switch styles to CSS custom properties from sdk-utils tokens ([ede8899](https://github.com/Ripwords/ReproJs/commit/ede8899))

### 🏡 Chore

- **release:** Extension changelog config + fix SDK repo casing ([34aa3bc](https://github.com/Ripwords/ReproJs/commit/34aa3bc))
- **sdk-utils:** Scaffold package ([abd9d08](https://github.com/Ripwords/ReproJs/commit/abd9d08))
- **github-app:** Default auto_create_on_intake to true for new installs ([a7fbab1](https://github.com/Ripwords/ReproJs/commit/a7fbab1))

### ✅ Tests

- **shared:** Align ReportSummaryDTO test with new assignees/milestone shape ([9dca620](https://github.com/Ripwords/ReproJs/commit/9dca620))

### ❤️ Contributors

- JJ <teohjjteoh@gmail.com>
- Jer-tan ([@jer-tan](https://github.com/jer-tan))

## sdk-v0.3.0

[compare changes](https://github.com/Ripwords/reprojs/compare/sdk-v0.2.1...sdk-v0.3.0)

### 🚀 Enhancements

- **shared:** Project invitation DTOs and inputs ([f7f38e3](https://github.com/Ripwords/reprojs/commit/f7f38e3))

### 🩹 Fixes

- **shared:** Allow null inviterEmail in InvitationDetailDTO ([9e672e2](https://github.com/Ripwords/reprojs/commit/9e672e2))
- **core:** Remove DOM fallback from screenshot auto mode ([a4ec71b](https://github.com/Ripwords/reprojs/commit/a4ec71b))
- **ui:** Cancelling the capture prompt closes the reporter ([3f3a7b7](https://github.com/Ripwords/reprojs/commit/3f3a7b7))
- **core:** Prevent screenshot hang and broken-image glyphs ([0f9f684](https://github.com/Ripwords/reprojs/commit/0f9f684))
- **recorder:** Align event pipeline with rrweb-player expectations ([b51ae61](https://github.com/Ripwords/reprojs/commit/b51ae61))

### ❤️ Contributors

- JJ <teohjjteoh@gmail.com>

## sdk-v0.2.1

[compare changes](https://github.com/Ripwords/reprojs/compare/sdk-v0.2.0...sdk-v0.2.1)

### 🚀 Enhancements

- **sdk:** Pause replay buffer while the report wizard is open ([bd64ef3](https://github.com/Ripwords/reprojs/commit/bd64ef3))

### 🩹 Fixes

- **sdk:** Close lifecycle gaps in pause/resume, capture, and reporter ([dce4455](https://github.com/Ripwords/reprojs/commit/dce4455))

### 💅 Refactors

- **recorder:** Drop unjustified \`as unknown as\` on stylesheet read ([4889dcd](https://github.com/Ripwords/reprojs/commit/4889dcd))

### ❤️ Contributors

- JJ <teohjjteoh@gmail.com>

## sdk-v0.2.0

[compare changes](https://github.com/Ripwords/reprojs/compare/sdk-v0.1.6...sdk-v0.2.0)

### 🚀 Enhancements

- **sdk-core:** Pixel-perfect screen-capture path via getDisplayMedia ([a93a239](https://github.com/Ripwords/reprojs/commit/a93a239))

### 🩹 Fixes

- **recorder:** Extract CSSOM rules and absolutize URLs in full snapshot ([ad8e527](https://github.com/Ripwords/reprojs/commit/ad8e527))

### 🤖 CI

- **sdk-release:** Generate CHANGELOG and GitHub Release for @reprojs/core ([5603973](https://github.com/Ripwords/reprojs/commit/5603973))

### ❤️ Contributors

- JJ <teohjjteoh@gmail.com>
