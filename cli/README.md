# kex

The command-line tool for [KEX](https://github.com/ram-ft/kex), the self-hosted code platform.
Link a folder to a KEX repository, then push, pull and switch branches with one word each.

## Install

Needs [Node.js](https://nodejs.org) 18+ and [Git](https://git-scm.com):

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
