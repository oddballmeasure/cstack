---
name: daemon
description: "One polling tick of the cstack daemon for this repo: preflight once, drain finished workers, judge merges with post-merge CI, settle orphans through resume-run, requeue retryable failures, then launch the oldest ready issues as Level B workers. The host service runs it every 10 minutes when something is due."
argument-hint: "(no arguments; one tick)"
disable-model-invocation: true
---

<!-- Adapted from Cardinal src/cardinal/daemon/loop.py (oddballmeasure/cardinal, same owner). -->

# Daemon

The daemon works the repo's issue queue with no human present. Each issue labelled `<prefix>:ready` becomes one standalone run, `issue-<N>`, worked by a detached Level B worker that runs `cstack:unit`. This skill is one tick. The service checks the queue every 10 minutes with `daemon-tick.mjs due`, a plain script, and starts a session for a tick only when something is due. A tick never waits for a worker. It launches, records, and ends.

Read the [cstack mode skill](../cstack/SKILL.md) first.

## Names

| Name | Value |
|---|---|
| `<root>` | The plugin root, two directories up from this skill's base directory. |
| `<repo>` | The target repo root: `git rev-parse --show-toplevel`. |
| `<tick>` | `node <root>/gates/daemon-tick.mjs` with `--repo-dir <repo> --json` on every call. |
| `<store N>` | `<repo>/.cstack/runs/issue-<N>`, absolute. |
| `<orch N>` | `node <root>/gates/orch.mjs --store <store N>` |
| `<log>` | `node <root>/skills/show-me-your-work/scripts/log.mjs <repo>/.cstack/runs/daemon/decisions.tsv` |

Labels use config `label_prefix` (default `cstack`). The daemon only reads `ready`. It never touches an issue labelled `proposed`: `cstack:scout` files those for a person to approve.

## Rules

- **One tick, then stop.** Do not arm a Monitor. Do not sleep. Do not run `cstack:unit` in this session. The service's next check is the wake-up.
- **One command per Bash call.** The allowlist matches whole commands. Do not join commands with `;` or `&&`, set shell variables, or add `echo $?`: the call is refused. The Bash result already reports a failed exit code.
- **Gates decide.** Take launches, orphans and retries from `daemon-tick.mjs`, never from your own reading of labels.
- **Never two workers for one issue.** `worker.mjs launch` leaves a live worker alone, and `select` skips it. Do not work around either.
- **Hard stops.** A `setup` inbox entry means a worker billed through an API key. Launch nothing in this tick or later ticks: step 4 creates `<repo>/.cstack/daemon.stop`, which holds the stop until a person deletes it. Report it first. Under `claude -p` there is no one to ask, so the report is the final message of the tick.

## Tick

Log one row per action with `<log> "daemon" "<action>" "<why>" "<evidence>" "<result>"`.

1. **Preflight, once per session.** If this session has not passed doctor yet, run `node <root>/skills/doctor/scripts/doctor.mjs --offline <repo>`. On any FAIL, end the tick and report the FAIL lines. Doctor is offline because the tick reads GitHub through the gates, which fail with a clear error when GitHub is down.
2. **Paused?** If `<repo>/.cstack/daemon.stop` exists, do steps 3 to 5 and 8 only. Launch, relaunch and requeue nothing.
3. **Scan.** Run `<tick> scan`. Each store line names its unit state, worker state, inbox count, and the flags `orphan` and `judge`.
4. **Drain.** For each store with an inbox count above 0, run `<orch N> inbox drain`. Act on the entries:
   - `setup`: a hard stop (see Rules). Create `<repo>/.cstack/daemon.stop` with the reason (the issue and the inbox entry) as its text. Finish this step, then skip steps 6 and 7.
   - `usage_limit`: nothing. The worker put the unit back to `ready` with a reset time, and `select` defers it.
   - `merged`, `done`, `error`, `needs-human`, `pr-open`: the unit settled its issue. Log it.
   - `crash`: step 5 settles it.
   - `denied`: the worker's allowlist refused calls it needed (`workers/U1.denied.txt`). Never relaunch it. Settle the issue as failed with kind `setup` through `cstack:settle`, and report each refused call first. A person adds the missing rule to config `permissions_allow`, under the `worker` key when only workers need it.
5. **Land and settle.**
   - For each `judge` store, run `node <root>/gates/post-merge.mjs --store <store N> --json` once, without `--wait`. It judges the merge commit's checks, re-runs a red one once, and files at most one follow-up issue. Log each `filed` follow-up.
   - For each `orphan` store, run `cstack:resume-run issue-<N>`. When paused, log each orphan and do not run resume-run, because it relaunches workers. The store has a launches file, so resume-run relaunches the worker once and settles a second death as `crash`. It never runs the unit in this session.
6. **Retry sweep.** Run `<tick> retry --apply`. With config `retry_after_hours` unset, it does nothing. Otherwise it relabels each errored issue whose failure kind is retryable and older than the window back to `ready`. `crash`, `setup` and `deploy` are never retried.
7. **Launch.** Run `<tick> select`. It lists open `ready` issues oldest first, skips live workers and usage-limit deferrals, and fills only the free slots of config `parallel`. For each `launch` entry, in order:
   ```sh
   <tick> prepare <N>
   node <root>/gates/worker.mjs launch --store <store N> --unit U1
   ```
   `prepare` creates `issue-<N>` with unit `U1` ready, or resets a stopped one. `worker.mjs` marks it `in-progress` and starts `cstack-<repo name>-issue-<N>-U1` through the host supervisor. The worker runs `/cstack:unit <N> --run issue-<N> --unit U1` and claims the issue itself.
8. **End the tick.** Reply with three lines: launched, settled or landed, and anything that needs a person. Then stop.

## Run it

Check what a tick would do, without a model: `node <root>/gates/daemon-tick.mjs due --repo-dir <repo>`. It exits 0 and names each reason when a tick is due, and exits 3 when there is nothing to do.

Interactive, for a trial: start Claude Code in the repo as `CSTACK_COORDINATOR=1 claude`, then type `/cstack:daemon` for one tick.

Headless, as a service on macOS or Windows: run `node <root>/gates/supervise.mjs daemon-file --repo-dir <repo>`. It writes a launchd agent (macOS) or a Task Scheduler command (Windows) under `<repo>/.cstack/daemon/` and prints the one install command for the human to run. The service runs `supervise.mjs daemon-run`, the same command as the systemd unit. A LaunchAgent runs only while the user is logged in. A Task Scheduler task needs the user logged in, unless they store a password for it themselves.

Headless, as a service on Linux: copy [the systemd user unit](references/cstack-daemon@.service) to `~/.config/systemd/user/`, check the plugin path (see **Plugin path**), then:

```sh
systemctl --user daemon-reload
systemctl --user enable --now "cstack-daemon@$(systemd-escape --path /path/to/repo).service"
loginctl enable-linger "$USER"
```

The unit runs `supervise.mjs daemon-run` in the repo, and `Restart=always` with `RestartSec=600` runs it again 10 minutes after it ends. `daemon-run` asks `daemon-tick.mjs due` first and exits when nothing is due. Otherwise it writes the coordinator allowlist to `.cstack/permissions/coordinator.json` and runs `claude -p "/cstack:daemon"` with `--permission-mode dontAsk` (no permission bypass), `CSTACK_COORDINATOR=1`, `CSTACK_HEADLESS=1`, an explicit `PATH`, and `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `CSTACK_PROGRAM_AUTONOMY` unset, so the daemon and its workers bill the subscription and the run's autonomy comes from config. Read its log with `journalctl --user -u 'cstack-daemon@*'`.

### Plugin path

`CSTACK_PLUGIN` in the unit names the plugin root that the daemon loads with `--plugin-dir`. Point it at a path that follows plugin updates:

- **Installed from a marketplace.** Use Claude Code's clone of the marketplace, `~/.claude/plugins/marketplaces/<marketplace>` (`%h/.claude/plugins/marketplaces/cstack` for cstack's own marketplace, the unit's default). cstack's marketplace lists the plugin at the repo root, so the clone is the plugin root. `claude plugin update` and marketplace updates move it. `~/.claude/plugins/installed_plugins.json` records each installed version and its `installPath`.
- **A git checkout.** Use the checkout. `git pull` updates it.

Never use the versioned cache directory, `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>`. Claude Code installs each update into a new directory and leaves the old one, so the daemon keeps running the old version. `cstack:doctor` warns when the version under `CSTACK_PLUGIN` differs from the installed version. The marketplace clone can run ahead of the installed version when the marketplace refreshes before the plugin updates. Run `claude plugin update`, then restart the unit with `systemctl --user restart "cstack-daemon@<escaped repo path>.service"`. A running daemon loads the new version only when it restarts.

A unit file copied before this check existed starts a model session on every tick. Copy the unit again, set `CSTACK_PLUGIN`, then run `systemctl --user daemon-reload` and restart it.

## Report

Per tick, the three lines from step 8. Numbers come from the gate output, not memory.
