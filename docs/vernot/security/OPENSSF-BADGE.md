# OpenSSF Best Practices badge: answers for the "passing" level

Answers for <https://www.bestpractices.dev> for `cipherandrowhq/vernot-protocol`. The form is a
self-certification: a maintainer logs in with GitHub, starts the project, and pastes the answers below.
Criteria names are those of the passing level, checked against the live list on 21 Dec 2026. The form
auto-fills some answers from the repository, so recheck each one when entering it.

**Result of this review:** almost every criterion is met on the evidence listed. Three items needed a change before answering (see "Gaps found and closed" at the end). Nothing here should be answered "Met" unless the evidence is true on
the day.

## Basics

| Criterion | Answer | Evidence |
| --- | --- | --- |
| description_good | Met | README opens with what VERNOT is and who it is for |
| interact | Met | `CONTRIBUTING.md`, `SUPPORT.md`, GitHub Issues and Discussions |
| contribution | Met | `CONTRIBUTING.md` |
| contribution_requirements | Met | `CONTRIBUTING.md` (one change per pull request, a failing test first, the spec changes with the code) |
| floss_license, license_location | Met | Apache-2.0, `LICENSE` at the root |
| floss_license_osi | Met | Apache-2.0 is OSI approved |
| documentation_basics, documentation_interface | Met | README, `docs/spec/VERNOT-SPEC.md`, `examples/`, vernot.dev |
| sites_https | Met | github.com, vernot.dev, npmjs.com, pypi.org |
| discussion | Met | GitHub Issues and Discussions (searchable, URL-addressable) |
| english | Met | All docs in English |
| maintained | Met | Releases v0.3.0, v0.4.0, v0.5.0 in the last two months |

## Change control

| Criterion | Answer | Evidence |
| --- | --- | --- |
| repo_public, repo_track, repo_interim | Met | Public git repository on GitHub with full history |
| repo_distributed | Met | git |
| version_unique, version_semver, version_tags | Met | SemVer (`CHANGELOG.md`), `v0.5.0` tags and releases |
| release_notes | Met | `CHANGELOG.md` and GitHub releases |
| release_notes_vulns | Met (N/A so far) | No fixed vulnerability with a CVE yet. `SECURITY.md` says security fixes are listed in `CHANGELOG.md` and in an advisory |

## Reporting

| Criterion | Answer | Evidence |
| --- | --- | --- |
| report_process | Met | `CONTRIBUTING.md`, issue templates in `.github/ISSUE_TEMPLATE` |
| report_tracker | Met | GitHub Issues |
| report_responses | Met | Maintainers answer; confirm the last 2 to 12 months have no ignored reports before answering |
| enhancement_responses | Met | Same |
| report_archive | Met | GitHub Issues and Discussions are public and searchable |
| vulnerability_report_process | Met | `SECURITY.md` |
| vulnerability_report_private | Met | GitHub private vulnerability reporting is on, and security@cipherandrow.com |
| vulnerability_report_response | Met | `SECURITY.md` promises a reply within 3 working days (the criterion needs 14 days or less) |

## Quality

| Criterion | Answer | Evidence |
| --- | --- | --- |
| build, build_common_tools, build_floss_tools | Met | `npm ci`, `tsc`; `python -m build` for the Python kit |
| test, test_invocation | Met | `npm test`, `npm run harness`, `pytest`; documented in `CONTRIBUTING.md` |
| test_most, test_continuous_integration | Met | `.github/workflows/ci.yml` on every pull request |
| test_policy, tests_are_added | Met | `CONTRIBUTING.md`: "A failing test first" and "never loosen, skip or delete a test" |
| tests_documented_added | Met | Same, and the pull request template |
| warnings, warnings_fixed | Met | `tsc` with `strict: true` and `ruff check .` (Python) run in CI and must pass |
| warnings_strict | Suggested | `strict` TypeScript is on |

## Security

| Criterion | Answer | Evidence |
| --- | --- | --- |
| know_secure_design, know_common_errors | Met | Spec Section 15, `docs/vernot/security/THREAT-MODEL.md`. The maintainers should read the criterion text before answering, since it asks for named knowledge of secure design and of common errors |
| crypto_published | Met | ML-DSA (FIPS 204), ML-KEM (FIPS 203), X-Wing (IETF draft), AES-256-GCM, SHA-2/3, Ed25519 (RFC 8032) |
| crypto_call | Met | The code calls libraries (`@noble/*`, Web Crypto) and does not reimplement the primitives in the TypeScript SDK |
| crypto_floss | Met | All libraries are open source |
| crypto_keylength | Met | NIST category 2 and above; AES-256; X25519 |
| crypto_working | Met | No broken algorithm is used |
| crypto_weaknesses | Met | No SHA-1, no MD5, no classic-only signature (spec 15.8) |
| crypto_pfs | N/A | Messages are not interactive sessions; spec 15.7 states BQE has no forward secrecy |
| crypto_password_storage | N/A | The library stores no passwords |
| crypto_random | Met | Web Crypto and library CSPRNGs only |
| delivery_mitm | Met | HTTPS for the repository and both package registries, npm provenance |
| delivery_unsigned | Met | No checksum is fetched over plain HTTP |
| vulnerabilities_fixed_60_days | Met | No known unpatched medium or higher vulnerability in this repository. The one Dependabot alert (a vitest dev tool) is fixed |
| vulnerabilities_critical_fixed | Met | None open |
| no_leaked_credentials | Met | GitHub secret scanning and push protection are enabled |

## Analysis

| Criterion | Answer | Evidence |
| --- | --- | --- |
| static_analysis | Met | CodeQL for TypeScript, Python and Actions on every pull request and weekly (`codeql.yml`) |
| static_analysis_fixed | Met once the next scan closes them | All CodeQL alerts triaged 21 Dec 2026; the four real ones are fixed in 0.6.0 and close on the next scan |
| static_analysis_common_vulnerabilities | Suggested | CodeQL's default security queries |
| static_analysis_often | Suggested | On every pull request |
| dynamic_analysis | Suggested | Property fuzzing in `harness/fuzz/` (100,000 runs), not run on every pull request. Node and Python are compared on random and broken input on changes to either, and every night |
| dynamic_analysis_unsafe | N/A | Memory-safe languages |
| dynamic_analysis_enable_assertions | Suggested | Tests and fuzz run with assertions on |
| dynamic_analysis_fixed | Met | No known unfixed vulnerability found by the fuzzers |

## Gaps found and closed (21 Dec 2026)

1. **warnings (Python): closed.** `ruff check .` (syntax errors and pyflakes findings) now runs in the Python CI job;
   ten findings were fixed first. `ruff==0.16.9` is pinned in the `dev` extra.
2. **static_analysis_fixed: closed with a triage.** The Security tab held 60 open code-scanning alerts, not none. They
   were triaged: two real low-risk findings fixed (file races in the MCP CLI, log injection in the refusal check), the rest
   dismissed with a written reason (test code, build-time site scripts, by-design file reads, false positives). The four
   fixed alerts close on the next scan after this reaches the public repo. Scorecard's own policy notes (pinned pip and
   Docker dependencies, Maintained, Code-Review) remain open and are not vulnerabilities.
3. **contribution_requirements, know_secure_design, know_common_errors: documented.** `CONTRIBUTING.md` now has "Code
   style and what a change must pass" and "Secure development".
4. **report_responses, enhancement_responses:** the repository was created on 8 Dec 2026 and has had no outside bug report
   or enhancement request yet (all 31 items are our own pull requests), so none was ignored. Answer "Met" with that note.

## After the badge

Add the badge to the README and to `docs/vernot/security/README.md`. It shows the project id from the
URL the form creates. The next step up, "silver", asks for a documented governance, two reviewers per
change and a signed-release process; `GOVERNANCE.md` and `RELEASING.md` already cover part of it.
