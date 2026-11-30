# KEX Actions (CI/CD)

Workflows are YAML files in `.kex/workflows/` of a repository. KEX schedules runs; a separate
**runner** process executes them. The KEX server never runs repository code itself.

## Workflow file

```yaml
name: CI
on:
  push:
    branches: [main, 'release/*']   # optional filter (glob: * within a segment, ** across)
  manual: {}                         # enables the "Run workflow" button
jobs:
  build:
    name: Build
    runs-on: docker:node:22          # or: host
    timeout-minutes: 20
    steps:
      - name: Install
        run: npm ci
      - name: Test
        run: npm test
  deploy-docs:
    needs: [build]                   # runs only if build succeeded
    runs-on: docker:alpine:3.20
    steps:
      - run: echo "docs"
        continue-on-error: true
```

Environment in every step: `CI=true`, `KEX_REPOSITORY`, `KEX_SHA`, `KEX_REF`, `KEX_EVENT`,
`KEX_RUN_NUMBER`, `KEX_WORKFLOW`, `KEX_JOB`. The working directory is the checked-out commit.


## Runners

1. Choose a shared secret and start KEX with it: `KEX_RUNNER_TOKEN=<long random string> npm start`.
2. On a build machine:

```sh
node runner/kex-runner.js --url https://kex.example.com --token <secret> --name builder-1 --docker
```

| Flag | Meaning |
|---|---|
| `--docker` | Accepts `runs-on: docker:<image>` jobs. Each step runs in a fresh container (`--rm`, memory/CPU/PID limits, `no-new-privileges`) with the checkout mounted at `/workspace`. **Recommended.** |
| `--unsafe-host-execution` | Accepts `runs-on: host` jobs and runs commands directly as the runner's OS user. Only for trusted repositories on a dedicated, disposable machine. |
| `--once` | Process at most one job, then exit (useful for testing). |

Each job receives a short-lived token that can only **read** its own repository (used to fetch
the commit) and post logs for that job. The token is redacted from logs and is invalidated
when the job finishes, is cancelled or times out. Jobs that outlive their timeout (plus two
minutes) are marked as errored.

Security notes:

- Runners execute arbitrary code from repositories, including code pushed by any collaborator.
  Run them on separate machines from the KEX server and its data.
- There is no secrets store yet; do not put credentials in workflow files.
