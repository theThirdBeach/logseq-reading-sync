## Summary
<!-- Briefly describe what changed and why. -->

## Type of Change
- [ ] Bug fix
- [ ] Feature / UX improvement
- [ ] Adapter update / new reading source
- [ ] Security / privacy / scaling hardening
- [ ] Documentation / CI / release tooling
- [ ] Refactor (no behavior change)

## Safety Invariants Checklist
- [ ] Zero destructive Logseq deletion API names anywhere in `index.js` or `src/**` (including comments).
- [ ] Zero secret/password/token/apiKey/clientSecret fields in any adapter's `getSettingsSchema()`.
- [ ] `dependencies` in `package.json` remains strictly `{"@logseq/libs": "^0.3.6"}` (dev tools live in `devDependencies`).
- [ ] `minify: false` preserved in `scripts/build.js` for Logseq Marketplace reviewability.
- [ ] No real personal URLs, tokens, credentials, or private highlights committed (use placeholders like `https://books.example.com`).
- [ ] Untrusted text rendered in UI or written into Logseq blocks is properly escaped/sanitized.

## Verification
- [ ] `npm run typecheck` passes with 0 diagnostics.
- [ ] `npm test` (and `npm run test:coverage` if applicable) passes.
- [ ] `npm run build` succeeds and `dist/index.html` contains zero `node_modules/` references.
- [ ] If touching `graph-writer.js` / `sync-engine.js`, tested against both Logseq DB and Markdown graphs (or ran `npm run test:real-graph`).

## Notes for Reviewers
<!-- Call out any migration steps, settings changes, upstream API versions tested, or follow-ups. -->
