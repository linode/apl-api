# ADR: Writes Through `commitAndPush`

- **Status:** Proposed
- **Date:** 2026-12-29
- **Decision owners:** APL engineering
- **Scope:** `src/values/values-repository.ts`, `src/values/worktree.ts`, `src/middleware/gate.ts`
- **Part of:** [ADR 0004](0004-resources-and-values-repository.md)

## Context

With `OtomiStack`, the session middleware opened a worktree and copied the whole FileStore for every POST, PUT, PATCH and DELETE, also when the request never wrote to git. The worktree was removed on the response's `finish` event. Every publish method then updated Root's FileStore with its own list of records, and a record left out of that list left Root stale.

## Decision

A resource writes with `values.commitAndPush(editor, (worktree) => ...)`:

1. A worktree is created from `Git.latestSha`.
2. The callback runs its checks against Root and writes through the `WorktreeWriter`.
3. `ValuesRepository` checks the API lock, commits and pushes.
4. After a successful push, Root's FileStore gets every file the worktree wrote or deleted.
5. The worktree is always removed, also when the callback or the push throws.

### The resource opens a write, and only when it changes git

The resource method calls `commitAndPush`, not a middleware. Writes that don't touch git, like a Dex user change, no longer get a worktree. One use case is one commit, which is what the operator already expects.

### Cleanup can't be forgotten

`commitAndPush` creates and removes the worktree itself, so a resource never opens or closes one by hand. A forgotten cleanup was the worktree leak fixed in ADR 0003.

### The callback can only write

The callback gets a `WorktreeWriter`: the write methods of the `Worktree`, without its Git client or its change list. A resource can't write a file past the change list, so Root's FileStore can't go stale.

### Only `ValuesRepository` updates Root's FileStore

After a successful push, `ValuesRepository` updates Root with every file the worktree recorded. Before, each publish method passed its own list of records, and a record left out of that list left Root stale.

### Files that aren't resources go through the Worktree too

`writeText`, `deleteFile` and `deleteDir` are recorded and update Root's FileStore. `createEmptyFile` writes to git only, like the managed workload values file. The method name says whether Root gets the file.

### Checks run after the worktree exists

A check like "does this name already exist" runs inside the callback, so it and the worktree's base see the same pushes. Checked before the worktree, a write that lands in between would be in the base, git would see an update, and the change would silently overwrite it. Checked after, that write is either seen by the check (409 or 404) or conflicts on rebase (409).

### A stale write with nothing to commit returns 409

When the worktree has nothing to commit but Root has seen a newer commit than the worktree's base, `commitAndPush` returns 409. Otherwise an identical write could return 200 for a resource that another request just deleted.

### Reads inside a write come from Root

The Worktree only writes; every read comes from Root's FileStore. No use case reads back what it wrote in the same request, so a per-session FileStore copy or an overlay isn't needed.

### Dex and Kubernetes calls stay outside the callback

They run in the resource, before or after `commitAndPush`, in the same order as before. The worktree stays open only for git.

### The API lock is checked twice

The API is locked while it moves to another values repository: when the git settings point to a new remote or branch (`PUT /v2/git`), Root clones the new repository and refuses writes until it is loaded. This happens once, when a platform moves its values to another repository.

`gateMiddleware` refuses a write before the resource starts, so a team delete can't remove users from Dex and then fail on git. `commitAndPush` checks again before saving, for a migration that starts while a write runs.

## Considered Options

- **A command queue with one writer per pod.** It removes push contention inside a pod, but writes would wait on each other, and writes with Dex calls don't fit a pure command. See ADR 0004.

## Consequences

- A callback must `await` every write. A write that isn't awaited can land after the commit and be lost. `@typescript-eslint/no-floating-promises` catches this in `src/resources` and `src/values`.
- A write that passes the second lock check can still push just before a git migration replaces Root. Pending writes are not drained. Git migration is rare and admin-only.
- Under many concurrent writes every session pushes at once and one wins per round, so total time grows with the number of writers. This comes from the push loop in ADR 0003 and is unchanged.
