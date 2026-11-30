# kex

The command-line tool for [KEX](https://github.com/ram-ft/kex), the self-hosted code platform.
Link a folder to a KEX repository, then push, pull and switch branches with one word each.

Needs **Git** installed (kex runs Git underneath).

## Install

**Windows (PowerShell), no Node.js needed:**

```powershell
irm https://raw.githubusercontent.com/ram-ft/kex/main/install.ps1 | iex
```

**macOS / Linux, no Node.js needed:**

```sh
curl -fsSL https://raw.githubusercontent.com/ram-ft/kex/main/install.sh | sh
```

**With Node.js 18+:**

```sh
npm install -g kex-git-cli
```

## Use

```sh
kex login https://kex-0td1.onrender.com          # paste a token (website → Settings → Personal access tokens, "repo")
kex connect https://kex-0td1.onrender.com/<you>/<project>.repo --create
kex push -m "First version"
kex pull
kex branch new demo
kex status
kex help
```

Full reference: https://github.com/ram-ft/kex#the-kex-command
