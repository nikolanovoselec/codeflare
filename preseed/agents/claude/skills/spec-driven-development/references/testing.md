## Test discipline

Every REQ marked `Status: Implemented` with non-manual ACs should have the required test coverage referencing its REQ ID; all-manual REQs use their legitimate manual method. Test discovery uses `test_globs` from `sdd/config.yml`. Detection is binary: the REQ ID literally appears in a test (in a test name, comment, or assertion message).

**Why REQ IDs in test files:** lets `spec-reviewer` verify which Implemented REQs have automated coverage without ambiguous prose matching.

```typescript
test('REQ-AUTH-001: rejects expired JWT tokens', () => {
  // ...
});
```

When `enforce_tdd: true` (default), these test-coverage status rules apply only to non-manual ACs. Legitimate manual coverage never causes demotion or requires `enforce_tdd: false`; mixed REQs still need the required automation for their non-manual ACs.

**Bug fix discipline:** write a failing test that reproduces the bug BEFORE writing the fix. The `tdd-guide` agent enforces this.

## TDD coverage targets

Recommended defaults, configurable per project:

| Layer | Target |
|---|---|
| Pure functions / utilities | 100% |
| API routes / handlers | 100% |
| Component rendering | 80% |
| Page-level integration | 80% |
| Default | 70% |

Guidance, not enforcement. The automated-coverage status rule applies only where non-manual ACs require it; legitimate manual verification is not an implementation gap.
