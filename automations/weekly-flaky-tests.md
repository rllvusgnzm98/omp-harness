# Weekly flaky-test automation

omp is a terminal agent. It does not store scheduled tasks in a project database, and it has no desktop Automations panel.

Use the operating system or CI to run `scripts/weekly-flaky-scan.sh`.

The script runs `demo-app` tests three times and writes `.omp/state/weekly-flaky-scan.txt`. It does not commit, push, or open a pull request.

Set `WEEKLY_USE_OMP=1` only when a model is configured. That adds a headless `omp -p --no-session` summary. It still does not push.

## cron

Template: `automations/weekly-flaky.cron`

```cron
0 9 * * 1 cd /workspace/omp-harness && scripts/weekly-flaky-scan.sh >> /tmp/omp-weekly-flaky.log 2>&1
```

Install with `crontab -e` only after you choose the machine and the path. This repository does not install the crontab.

## systemd timer

Templates:

- `automations/omp-weekly-flaky.service`
- `automations/omp-weekly-flaky.timer`

Copy them to `~/.config/systemd/user/`, adjust `WorkingDirectory`, then:

```sh
systemctl --user daemon-reload
systemctl --user enable --now omp-weekly-flaky.timer
```

Do not enable the timer unless you want the weekly run.

## GitHub Actions

Template: `.github/workflows/weekly-chore.yml.example`

Copy it to `.github/workflows/weekly-chore.yml` when the repository has a remote and you want the schedule.

The example checks out the repo, runs the scan, and opens a draft pull request only when the scan fails and `gh` can create one. It does not merge, and it does not enable auto-merge.

A draft PR needs `contents: write` and `pull-requests: write`, plus a branch that is not the default branch.
