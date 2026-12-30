# ADR: Resources and a Values Repository Instead of OtomiStack

- **Status:** Proposed
- **Date:** 2026-12-15, updated 2026-12-29
- **Decision owners:** APL engineering
- **Scope:** `src/otomi-stack.ts` (removed), `src/middleware/session.ts` (now `gate.ts`), `src/resources`, `src/values`, the handlers in `src/api`, `initApp` in `src/app.ts`

This ADR describes the architecture. The decisions behind it have their own ADRs:

| ADR                                                                           | Decides                                                                                          |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [0005 Writes through `commitAndPush`](0005-writes-through-commit-and-push.md) | How one write becomes one commit, when checks run, how Root's FileStore is updated, the API lock |
| [0006 Resource structure](0006-resource-structure.md)                         | One resource per resource type, `TeamResources` with rules, when to subclass, names              |

## Context

`OtomiStack` was one class of about 3,400 lines and 210 methods. It held the business rules of every resource, read and wrote the FileStore, ran git, and called Dex and Kubernetes.

The session middleware decided which `OtomiStack` a request got, based on the HTTP method:

- A GET got Root, the stack that follows the remote.
- A POST, PUT, PATCH or DELETE got a new session stack: a worktree plus a full copy of the FileStore, even when the request never writes to git, like a Dex user change.

Handlers called `req.otomi.<method>()` and never knew which one they got. The layers a reader expects in an API (handler, business rules, domain, storage) all existed, but mixed in one class.

## Decision

Split `OtomiStack` into three layers:

1. **Handlers** only translate HTTP: they read the request, call a resource and return the result.
2. **Resources** hold the business rules, one per resource type, like network policies or teams. Team Resources share their common steps (create, update, delete, exists check) and only add their own rules.
3. **Values** give access to the values repository. Reads come from the API's own clone, kept in memory. Each write gets its own temporary worktree, becomes one commit, and updates the clone once it is pushed.

The resources are created once when the API starts, not per request. Every write takes the **editor** as its first parameter: the email of the user who made the change, read by the handler from `req.user` and used as the commit author.

Terms (Values Repository, Root, Worktree, Team Resource, Service) follow the apl-api glossary.

## Folder Structure

```text
src/
├── app.ts               initApp: creates Root, ValuesRepository and the resources; middleware; routes
├── socket.ts            Socket.IO server for status updates
├── middleware/          JWT, authz (x-acl), rate limits, errors, gate.ts (not loaded / locked)
├── api/
│   ├── v1/, v2/         One file per path, one function per operationId: params in, res.json out
├── resources/           Business rules, one file per resource type
│   ├── index.ts         createResources(values) and resources(req)
│   ├── team-resources.ts  TeamResource interface, TeamResourceRules, TeamResources
│   ├── netpols.ts, services.ts, builds.ts        Rules only
│   ├── coderepos.ts, workloads.ts, policies.ts   Subclasses of TeamResources
│   ├── sealedsecrets.ts, namespace-sealedsecrets.ts
│   ├── teams.ts, users.ts, settings.ts, apps.ts, catalogs.ts
│   ├── kubernetes.ts, cloudshells.ts, maintenance.ts, session.ts, dashboard.ts   Not stored in git
│   ├── assert.ts        Shared request checks
│   └── fake-values.ts   Fake ValuesRepository for resource tests
├── values/              Access to the Values Repository
│   ├── values-repository.ts  Reads from Root, commitAndPush
│   ├── worktree.ts      Worktree and WorktreeWriter: the files of one change
│   ├── root.ts          Root: clone, FileStore, sync, lock, core.yaml
│   └── git-config.ts    Git config stored in the cluster
├── fileStore/           In-memory FileStore and the file path per resource kind
├── git.ts, git/         Git client: worktrees, commit, push with retry
├── clients/             Dex client
├── utils/               Helpers per domain: sealed secrets, Gitea, Harbor, k8s, workloads
└── openapi/             The OpenAPI spec: routes, models, x-acl
```

## Components

Each layer only calls the layer below it.

```mermaid
flowchart TB
    client(["Console / API client"])

    subgraph http["HTTP — src/app.ts, src/middleware"]
        mw["JWT → OpenAPI validation + authz (x-acl)"]
        gate["Gate middleware<br/>(rejects until loaded, writes while locked)"]
    end

    subgraph handlers["Handlers — src/api"]
        h["One function per operationId<br/>params in, res.json out"]
    end

    subgraph resources["Resources — src/resources"]
        tr["TeamResources<br/>list · get · create · replace · patch · delete · exists check"]
        rules["Rules per resource<br/>netpolRules · serviceRules · buildRules(isAppEnabled)"]
        assert["assert.ts<br/>shared request checks"]
    end

    subgraph values["Values — src/values"]
        vr["ValuesRepository<br/>reads · commitAndPush · isAppEnabled"]
        wt["Worktree<br/>(WorktreeWriter)"]
        root["Root<br/>git · FileStore · sync · lock"]
    end

    subgraph storage["Storage"]
        fs[("Root FileStore<br/>in memory")]
        git["Git — src/git.ts"]
    end

    remote[("Values repository<br/>git-server")]

    client --> mw --> gate --> h
    h -->|"resources(req)"| tr
    tr --> rules --> assert
    tr -->|reads| vr
    tr -->|"commitAndPush(editor, callback)"| vr
    vr --> wt
    vr --> root
    root --> fs
    root --> git
    wt --> git
    git --> remote
```

| Layer     | Folder                         | Knows about                                    | Does not know about                  |
| --------- | ------------------------------ | ---------------------------------------------- | ------------------------------------ |
| HTTP      | `src/app.ts`, `src/middleware` | Express, JWT, authz, the API lock              | Resources, git                       |
| Handlers  | `src/api`                      | `req`/`res`, `resources(req)`                  | Rules, FileStore, git                |
| Resources | `src/resources`                | Business rules, `ValuesRepository`, the editor | HTTP, `SessionUser`, file paths, git |
| Values    | `src/values`                   | Root, Worktree, file paths, commit and push    | Business rules                       |
| Storage   | `src/fileStore`, `src/git.ts`  | YAML files, git commands                       | Everything above                     |

## Classes

### Composition

`initApp` is where the objects are wired. `createResources(values)` builds every resource and returns the `Resources` registry. This is manual dependency injection, without a DI container: handlers are loaded per `operationId`, so a container would only be used to look things up, and tsyringe's decorator metadata doesn't work under `tsx`.

```mermaid
classDiagram
    direction TB

    class InitApp["initApp"] {
        <<composition root>>
    }
    class CreateResources["createResources(values)"] {
        <<factory>>
    }
    class Resources {
        <<interface>>
        registry in app.locals
    }
    class Handler["API handlers"]
    class Root
    class ValuesRepository
    class TeamResources
    class CodeRepos
    class Workloads
    class Policies
    class SealedSecrets
    class OtherResources["Other resource classes"]

    InitApp ..> Root : creates unless supplied
    InitApp ..> ValuesRepository : creates
    InitApp ..> CreateResources : calls
    InitApp ..> Resources : stores in app.locals
    CreateResources ..> Resources : returns
    CreateResources ..> TeamResources : netpols · aplServices · builds
    CreateResources ..> CodeRepos : creates
    CreateResources ..> Workloads : creates
    CreateResources ..> Policies : creates
    CreateResources ..> SealedSecrets : creates
    CreateResources ..> OtherResources : creates
    Handler ..> Resources : resources(req)
```

### Team Resources

```mermaid
classDiagram
    direction TB

    class Resources {
        <<interface>>
    }
    class Handler["API handlers"]
    class TeamResource {
        <<interface>>
        list · get · create · replace · patch · delete
    }
    class TeamResources {
        shared steps
        #newResource · replacedResource · patchedResource
    }
    class TeamResourceRules {
        <<interface>>
        checkNew · checkChange
    }
    class CodeRepos
    class Workloads
    class Policies
    class SealedSecrets
    class ValuesRepository {
        reads · commitAndPush(editor, callback)
    }
    class WorktreeWriter {
        <<type>>
        write · delete · writeInNamespace · deleteInNamespace
        writeText · createEmptyFile · deleteFile · deleteDir
    }

    Handler ..> Resources : resources(req)
    Resources o-- TeamResource
    TeamResource <|.. TeamResources : implements
    TeamResource <|.. SealedSecrets : implements
    TeamResources <|-- CodeRepos
    TeamResources <|-- Workloads
    TeamResources <|-- Policies
    TeamResources o-- TeamResourceRules : rules passed in
    TeamResources --> ValuesRepository
    SealedSecrets --> ValuesRepository
    TeamResources ..> WorktreeWriter : writes in callback
```

| Arrow                        | Means                                       |
| ---------------------------- | ------------------------------------------- |
| Solid line, hollow triangle  | Extends: subclass → parent                  |
| Dashed line, hollow triangle | Implements: class → interface               |
| Solid arrow                  | Holds a reference, given in the constructor |
| Dashed arrow                 | Uses, creates or calls                      |
| Hollow diamond               | Groups instances that exist on their own    |

`WorktreeWriter` is a `Pick` of `Worktree`, and the rule objects satisfy `TeamResourceRules` structurally; neither is a declared class.

## A Write Request

### Before

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant M as Session middleware
    participant H as Handler
    participant S as OtomiStack (session)
    participant W as Worktree
    participant G as git-server
    participant R as OtomiStack (Root)

    C->>M: POST /v2/teams/demo/netpols
    M->>W: worktree add (every write method)
    M->>S: new OtomiStack + full FileStore copy
    M->>H: req.otomi = session stack
    H->>S: req.otomi.createAplNetpol(teamId, body)
    S->>S: validate, exists check (session FileStore copy)
    S->>S: toTeamObject
    S->>W: fileStore.set + git.writeFile
    S->>W: doDeployment → commit
    W->>G: pushWithRetry
    S->>R: fileStore.set(record)
    H-->>C: 200
    M->>W: on 'finish': cleanSession → worktree removed
```

### After

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant H as Handler
    participant N as netpols (TeamResources)
    participant V as ValuesRepository
    participant W as Worktree
    participant G as git-server

    C->>H: POST /v2/teams/demo/netpols
    H->>N: resources(req).netpols.create(req.user.email, teamId, body)
    N->>V: commitAndPush(editor, write)
    V->>W: create from Git.latestSha
    V->>N: callback
    N->>N: netpolRules.checkNew
    N->>V: exists check (Root FileStore)
    N->>N: toTeamObject
    N->>W: write(netpol)
    V->>V: locked? → 503
    W->>W: commit
    W->>G: pushWithRetry
    V->>V: Root FileStore updated
    V->>W: remove
    N-->>H: netpol
    H-->>C: 200
```

A GET goes handler → resource → `ValuesRepository` → Root's FileStore.

## What Changed

In the code:

- **No session per write.** The session middleware no longer creates an `OtomiStack` with a worktree for every POST, PUT, PATCH and DELETE. A worktree is created per `commitAndPush`, only for writes that change git.
- **One FileStore.** A session no longer gets its own copy of the FileStore. Every read, also inside a write, comes from Root's FileStore. The worktree is only written to.
- **One place updates Root.** Each publish method no longer passes its own records to Root. `ValuesRepository` updates Root from the files the worktree wrote or deleted, after the push.
- **Cleanup in `finally`.** The worktree is no longer removed on the response's `finish` event, but when `commitAndPush` ends, also on an error.
- **Resources instead of `req.otomi`.** Handlers call `resources(req).<resource>`, built once in `initApp`, instead of a per-request `OtomiStack`. The editor is a parameter instead of a field on the session.
- **Root split off.** Clone, sync, lock and `core.yaml` moved from `OtomiStack` to `Root`. `OtomiStack` and `src/middleware/session.ts` are deleted; `gateMiddleware` only rejects requests until Root is loaded and writes while it is locked.

For clients, routes and responses stay the same, except:

- A write with nothing to commit on a base older than Root returns 409, so it can't hide a concurrent delete.
- A settings edit writes only the edited setting. Git config changes only through `/v2/git`.
- The AI endpoints are removed (`/alpha/ai/models`, `/alpha/teams/{teamId}/agents`, `/alpha/teams/{teamId}/kb`).

## Considered Options

- **Split `OtomiStack` into a read class and a write class.** Small and safe, but it leaves two large classes with every resource mixed in.
- **A command queue with one writer per pod.** It removes push contention inside a pod. It's the biggest change, writes would wait on each other, and writes with Dex calls don't fit a pure command.

## Consequences

- Root only learns about commits made outside the API (the operator, someone pushing to git) at the next periodic sync. Until then a create can pass the exists check and overwrite a resource that is already in git. This already happened with `OtomiStack`. Requesting a sync after a push that rebased onto foreign commits would shorten the window, but changes `src/git.ts` and is left for a separate decision.
- The consequences of each decision are listed in ADRs 0005 and 0006.
