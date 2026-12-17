# Changelog

## 1.0.0

- Initial public release of **SessionZero** for DeepSeek Harness `0.3.0-rc.3`.
- Sidebar **Delete session…** action with confirmation dialog and open/archived warnings.
- Permanent deletion of local JSONL session records, projection cache, workspace accounting, archive and pin flags.
- Recursive cleanup of `origin: "subagent"` descendants while preserving ordinary forks.
- Safe live-session handling: stop/wait, final flush, detach, and failure instead of false success.
- Ghost-session cleanup and startup bookkeeping sweep.
- Client list refresh, `api-session/removed` broadcast, CSRF/origin checks, serialized requests, and realpath containment.
- English default README with a Chinese translation, language-matched hero visuals, and MIT license.
- Published to npm as `dsh-sessionzero@1.0.0`.
