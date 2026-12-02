# ADR: Git Writes Without Shared State Between Sessions

- **Status:** Accepted
- **Date:** 2026-11-28
- **Decision owners:** APL engineering
- **Scope:** `src/git.ts`, `OtomiStack.requestSync()`, the publish flow in `src/otomi-stack.ts`, `checkAgainstGit` in `src/app.ts`

## Context

Under many concurrent API writes, customers saw two errors:

- `Cannot fast-forward your working tree.`
- `Failed to remove upstream commits!`

Every write request gets a **session**: a git worktree at `/tmp/otomi/values/{sessionId}`, created from **Root** (the clone at `GIT_LOCAL_PATH`). All worktrees share Root's `.git` directory. That means one object database, one `.git/config`, one `.git/shallow`, and one set of refs, including `refs/remotes/origin/main`.

The old flow ran git commands on Root and on the shared `.git` files from many requests at the same time:

| Step            | Old behaviour                                     | What went wrong                                                                               |
| --------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Session open    | `pull --rebase --depth 5` on Root                 | Concurrent pulls on one checkout: `index.lock`, `shallow.lock`, "Cannot fast-forward"         |
| Worktree setup  | `addConfig()` per worktree                        | Concurrent writes to the shared `.git/config`: `could not lock config file`                   |
| Session save    | `pull --rebase --depth 5` + `push origin`         | Both write `refs/remotes/origin/main`: `cannot lock ref`; `--depth` rewrites `.git/shallow`   |
| Every 3rd retry | Root recovery: `merge -X theirs` + `push --force` | Merge commits on Root (divergence). The force push **deleted other sessions' pushed commits** |
| After publish   | `rootStack.git.git.pull()`                        | Yet another concurrent pull on Root                                                           |

A stress test against a real git remote (`npm run test:git-stress`) reproduced all of it. In 60 requests: 13× "Cannot fast-forward", 14× "divergent branches", 27× "Failed to remove upstream commits!", and **10 lost commits**. With the force push disabled there were 0 lost commits, so the force push caused the data loss. On a cluster running `main`, 10 concurrent team creations returned 200 for all 10, but team `bl07` was never in the remote. The force push overwrote it.

## Decision

Sessions share nothing that git writes concurrently, and Root has exactly one writer. No lock around git commands.

### TL;DR

We use the local git storage that all worktrees already share, instead of the network and shared refs:

1. **Worktrees start from `Git.latestSha`.** That's the newest commit pushed from this pod, and it's already in the shared object database. A new session starts up to date without a Root pull or a fetch. When a push loses to another session in this pod, the session rebases onto that session's commit locally. It only fetches when someone outside the pod pushed. On a cluster with 45 concurrent writes, this cut ~45 parallel fetches down to 1.
2. **Root never pushes and never merges.** Root only follows the remote with `fetch` + `reset --hard`. The force push that deleted other sessions' commits is gone. After a publish, Root's FileStore is updated in memory and its checkout isn't touched. Root also remembers the pushed commit, so the next sync doesn't reload the FileStore for our own writes.
3. **`requestSync()` runs one sync at a time.** The periodic check is Root's only git writer. Callers during a running sync share it, so Root's checkout never sees two git commands at once.
4. **Sessions don't write shared git state.** They fetch into their own `FETCH_HEAD`, push by URL, and don't write `.git/config`. That removed the `cannot lock ref` and `could not lock config file` errors.

### A write request

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Session (worktree)
    participant G as Shared .git
    participant R as Remote (git-server)
    participant F as Root FileStore

    C->>S: POST / PUT / DELETE
    S->>G: worktree add, starting from Git.latestSha<br/>(Root's branch if not set yet)
    S->>S: write files, commit
    loop until the push is accepted
        alt a session in this pod pushed since the last try
            S->>G: rebase onto Git.latestSha (local, no network)
        else
            S->>R: fetch into own FETCH_HEAD
            S->>S: rebase onto FETCH_HEAD
        end
        S->>R: push HEAD to the remote branch (by URL)
        R-->>S: accepted, or rejected because another push won
    end
    S->>S: Git.latestSha = pushed commit
    S->>F: update FileStore in memory
    S->>F: fileStore.commitSha = pushed commit,<br/>unless the rebase merged other changes into our files
    S->>G: worktree remove
    S-->>C: 200
```

### Root's periodic sync

```mermaid
sequenceDiagram
    participant T as checkAgainstGit (interval)
    participant O as Root (requestSync)
    participant R as Remote (git-server)

    T->>O: requestSync()
    Note over O: one sync at a time,<br/>callers during a sync share it
    O->>R: ls-remote: latest commit
    alt remote differs from Root's checkout
        O->>R: fetch
        O->>O: reset --hard, clean
        O->>O: Git.latestSha = synced commit,<br/>unless a session pushed during the sync
        opt checkout differs from fileStore.commitSha
            O->>O: loadValues() into the FileStore
        end
    end
    Note over T,O: a failed sync is logged and retried on the next interval
```

The table lists every change.

| Area                  | Now                                                                                                                                                    | Replaces                                                             | Why                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Root sync             | `fetch` + `checkout` + `reset --hard origin/<branch>` + `clean`                                                                                        | `pull --rebase` with merge/force-push recovery                       | Root never commits, so a reset loses nothing and always succeeds. No merge commits, no force push.                                                                   |
| Root sync runs        | `OtomiStack.requestSync()`: one sync at a time; callers during a sync share it and schedule one more run                                               | Uncoordinated pulls from session open, publish and `checkAgainstGit` | One writer for Root's checkout                                                                                                                                       |
| Root fetch            | No `--depth`                                                                                                                                           | `--depth 5`                                                          | `--depth` rewrites `.git/shallow` while session git commands read it: `fatal: shallow file has changed since we read it` (seen on a cluster)                         |
| Session open          | No Root pull. Worktree starts from `Git.latestSha`, or Root's branch when there is none yet                                                            | `pull` on Root before `worktree add`                                 | `latestSha` is the newest commit pushed from this process. It is already local (shared objects), so no network and no Root writes                                    |
| Session fetch         | `fetch --refmap= <url> refs/heads/<branch>` into the worktree's own `FETCH_HEAD`                                                                       | `pull origin`                                                        | An empty refmap writes no shared remote-tracking ref                                                                                                                 |
| Session push          | `push <url> HEAD:refs/heads/<branch>`                                                                                                                  | `push origin`                                                        | Pushing by URL does not update the shared remote-tracking ref                                                                                                        |
| Session retry         | Rebase onto `Git.latestSha` locally when another session here pushed since the last try; fetch otherwise. Only fetches count toward `GIT_PUSH_RETRIES` | Fetch on every attempt; every 3rd attempt the Root recovery          | See "Push contention" below                                                                                                                                          |
| Worktree config       | No `addConfig()` per worktree                                                                                                                          | `addConfig()` per worktree                                           | Worktrees already share Root's `.git/config`                                                                                                                         |
| After publish         | No Root git operation. Root's FileStore is updated in memory as before                                                                                 | `rootStack.git.git.pull()`                                           | Root lagging behind is fine: new worktrees start from `latestSha`                                                                                                    |
| `fileStore.commitSha` | The commit the FileStore holds. `trackPublishedCommit` moves it to our pushed commit when the push was built on it                                     | Root's checkout commit, for both                                     | Root's checkout still follows the remote on every sync, but the FileStore only reloads for changes from outside the pod. See "Keeping the FileStore in memory" below |
| `latestSha` sync      | A Root sync moves `latestSha` to the synced commit, unless a session pushed during the sync. A git config change clears it                             | -                                                                    | New sessions start from what the FileStore shows, not from an older commit of ours                                                                                   |
| Empty save            | `save()` skips the push when there was nothing to commit                                                                                               | Pushed anyway                                                        | Nothing to publish                                                                                                                                                   |
| Workload delete       | Removes the workload, values and managed values files from the FileStore                                                                               | Removed only the workload file                                       | The FileStore must match what we pushed, now that our own pushes no longer trigger a reload                                                                          |
| `checkAgainstGit`     | Catches and logs any failure of the periodic check                                                                                                     | Threw after retries                                                  | It runs from `setInterval`; an unhandled rejection stopped the process (seen on a cluster)                                                                           |
| `GIT_PUSH_RETRIES`    | Default 20                                                                                                                                             | Default 12                                                           | At 12, 5–7 of 60 stress requests still failed                                                                                                                        |
| Guards                | `pull()` throws on a session; `pushWithRetry()` and `requestSync()` throw on the wrong clone                                                           | "Root only" comments                                                 | The rule is enforced instead of documented                                                                                                                           |

### Push contention

Git accepts only one push per branch at a time. When several sessions push from the same commit, one wins and the rest are rejected. They then have to rebase onto the new commit and try again.

We used to fetch from the remote before every retry. With N sessions that adds up to N(N+1)/2 fetches, so the count grows quadratically. On a cluster with 45 concurrent writes, git-server was stuck at its CPU limit, and requests finished at about one every 35 s.

Sessions A and B both start from commit X. A pushes A1 first, and we store A1 in Git.latestSha. B's push is rejected. Every worktree shares Root's .git/objects, and A created A1 in its worktree, so B already has A1 on disk. B runs git rebase A1 without fetching, which puts its commit on top as B1, and pushes B1 as a fast-forward. B only fetches when the winning commit came from outside the pod and isn't on disk.

A session only retries locally when another session in the pod just pushed. That session is then finished, so it won't compete again. With 10 sessions pushing at once, a session loses at most 9 times. GIT_PUSH_RETRIES therefore only limits fetch retries: those can keep failing, for example when the remote is unreachable, while local retries always resolve on their own.

This approach is based on [Scaling Git at OpenAI](https://openai.com/index/scaling-git-at-openai/). OpenAI found that concurrent pushes only conflict on the branch ref. Their solution was to make retrying after a rejected push as cheap as possible.

### Keeping the FileStore in memory

After a publish we update Root's FileStore in memory. We used to reload it anyway on the next sync, because Root's commit never matched the remote after our own push. That reload is expensive and opens a race: a write that lands during the reload disappears from memory until the next sync.

Root now tracks two commits. `git.commitSha` is Root's checkout on disk, and `fileStore.commitSha` is the commit the FileStore holds. When a push was built directly on `fileStore.commitSha`, `trackPublishedCommit` moves it to the pushed commit. The next sync still updates the checkout on disk, so the files in the pod match the remote when we debug. It skips the reload, because the FileStore already holds that commit. `fileStore.commitSha` doesn't move during a sync, because `loadValues()` could replace the FileStore without that write. Instead the sync runs once more and loads it.

This only works if the FileStore holds exactly what we pushed. A rebase can break that. When two requests edit different lines of the same file, git merges both edits, but memory only has the last request's version. After the push we compare our files with what the session committed. If they differ, `fileStore.commitSha` stays where it is and the next sync reloads.

A save with nothing to commit doesn't touch Root's FileStore. Its records can be older than what Root already holds.

The sync checks the checkout and the FileStore separately. If a reload fails after the checkout was updated, the next sync still reloads.

## Considered Options

- **A lock around all git commands.** The values layout keeps concurrent writes on separate files, so a lock would slow down the whole API for no gain.
- **A push queue per pod.** Running only the rebase and push one at a time would also remove the rejected pushes. We left it out because `latestSha` already removes the expensive fetches without a lock. It's the next step if rejected pushes turn out to load git-server.
- **Group commit.** Sending all waiting commits in one push gives the most throughput, but requests would then depend on each other's results. Worth considering after a push queue.
- **A custom git backend**, like OpenAI's Pando from the same article. That's a server-side change and out of scope for apl-api.

## Consequences

- Two writes to the same lines of a file now fail with an error. The old code silently kept one side.
- There are more push attempts than before. A rejected push is cheap for git-server, though not free.
- `latestSha` is kept in memory. After a restart the first session starts from Root's branch and fetches before pushing.
- Root's checkout can run behind the remote until the next periodic sync. Reads are not affected, because they come from the FileStore.
- A write that lands while a sync reloads the FileStore is missing from memory for a moment. The same sync then runs once more and loads it.
- After a merged edit, Root reloads on the next sync. Until then a new request can see the old content and overwrite the merged edit. The old code had the same window.
- Every write must update the FileStore with all the files it pushed. A missing file stays wrong in memory until something outside the pod pushes or the pod restarts.
- Fetch and push pass the authenticated URL as an argument, so the git password shows up in `ps` inside the pod. It already did through the `origin` URL. We accept this, because anyone who can run `ps` in the pod can also read its environment.
- The session branch is now deleted together with its worktree. Branches left behind by a crash stay until someone cleans them up.
- Multiple API replicas still work correctly, but the `latestSha` speedup only helps within one pod. Each pod's FileStore still only sees other pods' writes after its periodic sync.
