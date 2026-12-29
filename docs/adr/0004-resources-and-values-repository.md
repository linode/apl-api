# ADR: Resources and a Values Repository Instead of OtomiStack

- **Status:** Proposed
- **Date:** 2026-12-15
- **Decision owners:** APL engineering
- **Scope:** `src/otomi-stack.ts` (removed), `src/middleware/session.ts` (now `gate.ts`), `src/resources`, `src/values`, the handlers in `src/api`, `initApp` in `src/app.ts`

## Context

`OtomiStack` was one class of about 3,400 lines and 210 methods. It held the business rules of every resource, read and wrote the FileStore, ran git, and called Dex and Kubernetes.

The session middleware decided which `OtomiStack` a request got, based on the HTTP method:

- A GET got Root, the stack that follows the remote.
- A POST, PUT, PATCH or DELETE got a new session stack: a worktree plus a full copy of the FileStore, even when the request never writes to git, like a Dex user change.

Handlers called `req.otomi.<method>()` and never knew which one they got. The layers a reader expects in an API (handler, business rules, domain, storage) all existed, but mixed in one class. Writes for the same kind of resource repeated the same steps: check that it exists, build the object, save, deploy.

## Decision

### TL;DR

1. **`ValuesRepository`** is the one object per pod for the values. Reads come from Root's FileStore. Writes go through `commitAndPush`.
2. **`commitAndPush(editor, write)`** creates a **Worktree**, runs the callback, commits and pushes. After a successful push it updates Root's FileStore. It always removes the worktree. The callback only gets a `WorktreeWriter` (the write methods), so a resource can't reach the Git client or the change list and leave Root's FileStore stale.
3. **Resources** hold the business rules, one per resource type. Their names are plural: `netpols`, `builds`, `aplServices`.
4. **`TeamResources`** holds the steps every Team Resource repeats. A resource's own business rules are passed in as a `TeamResourceRules` object. A resource with its own write steps extends it and overrides only what differs.
5. **`app.locals.resources`** is built once in `initApp`. Handlers reach it through `resources(req)`. Each resource takes only the `ValuesRepository`.
6. **`Root`** (`src/values/root.ts`) is the API's clone and FileStore: clone, sync, lock and `core.yaml`. Middlewares reach its state through resources, never directly.

Terms (Values Repository, Root, Worktree, Team Resource, Service) follow the apl-api glossary.

### Components

Each layer only calls the layer below it.

```mermaid
flowchart TB
    client(["Console / API client"])

    subgraph http["HTTP — src/app.ts, src/middleware"]
        mw["JWT → OpenAPI validation + authz (x-acl)"]
        session["Gate middleware<br/>(rejects until loaded, writes while locked)"]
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
        wt["Worktree<br/>(WorktreeWriter: write · delete)"]
        root["Root<br/>git · FileStore · sync · lock"]
    end

    subgraph storage["Storage"]
        fs[("Root FileStore<br/>in memory")]
        git["Git — src/git.ts"]
    end

    remote[("Values repository<br/>git-server")]

    client --> mw --> session --> h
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

#### Application composition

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
        resource registry in app.locals
    }
    class Handler["API handlers"]
    class Root
    class TeamResources
    class CodeRepos
    class Workloads
    class Policies
    class SealedSecrets
    class OtherResources["Other resource classes"]

    InitApp ..> Root : creates unless supplied
    InitApp ..> CreateResources : calls
    InitApp ..> Handler : registers routes
    InitApp ..> Resources : stores in app.locals
    CreateResources ..> Resources : returns
    CreateResources ..> TeamResources : creates netpols · services · builds
    CreateResources ..> CodeRepos : creates
    CreateResources ..> Workloads : creates
    CreateResources ..> Policies : creates
    CreateResources ..> SealedSecrets : creates
    CreateResources ..> OtherResources : creates
    Handler ..> Resources : resolves resources(req)
```

#### Class hierarchy and dependencies

The diagrams split at `TeamResources`: the first shows how handlers reach it, and the second shows its implementations and dependencies.

**Handlers and Team Resource contract**

```mermaid
classDiagram
    direction TB

    class Resources {
        <<interface>>
        resource registry in app.locals
    }
    class Handler["API handlers"] {
        calls resources(req)
    }
    class TeamResource {
        <<interface>>
        list · get · create · replace · patch · delete
    }
    class TeamResources {
        shared implementation
    }
    class SealedSecrets

    Handler ..> Resources : resolves resources(req)
    Resources o-- TeamResource : aggregates TeamResource instances
    TeamResource <|.. TeamResources : implements
    TeamResource <|.. SealedSecrets : implements
```

**TeamResources implementations and dependencies**

```mermaid
classDiagram
    direction TB

    class TeamResources {
        shared implementation
    }
    class TeamResourceRules {
        <<interface>>
        checkNew · checkChange
    }
    class CodeRepos
    class Workloads
    class Policies
    class ValuesRepository {
        reads · commitAndPush(editor, callback)
    }
    class WorktreeWriter {
        <<type alias>>
        write · delete · writeText
    }
    TeamResources <|-- CodeRepos : extends
    TeamResources <|-- Workloads : extends
    TeamResources <|-- Policies : extends
    TeamResources o-- TeamResourceRules : aggregates supplied rules
    TeamResources --> ValuesRepository : injected via constructor
    TeamResources ..> WorktreeWriter : writes in callback
```

#### Separate resource classes

The grouped node represents separate classes, not a shared base class. Each receives the shared `ValuesRepository`.

```mermaid
classDiagram
    direction TB

    class OtherResources["Teams · Users · Session · Settings · Apps · Catalogs · Kubernetes · CloudShells · Maintenance · ..."] {
        separate resource classes
    }
    class ValuesRepository
    class Dex {
        <<external>>
    }
    class Cluster["Kubernetes API"] {
        <<external>>
    }
    class Gitea {
        <<external>>
    }
    class Harbor {
        <<external>>
    }
    class LinodeAPI["Linode API / Object Storage"] {
        <<external>>
    }

    OtherResources --> ValuesRepository : injected via constructor
    OtherResources ..> Dex : Teams · Users
    OtherResources ..> Cluster : Apps · Kubernetes · CloudShells · Settings
    OtherResources ..> Gitea : Maintenance
    OtherResources ..> Harbor : Maintenance
    OtherResources ..> LinodeAPI : Session regions · Settings object-storage wizard
```

#### UML arrow legend

| Arrow                        | Meaning                                                                                                                          | Example in the diagram                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Solid line, hollow triangle  | **Inheritance / generalization:** `B` is a specialized subclass of `A`, sharing its behavior; the triangle points to the parent. | `TeamResources <\|-- CodeRepos`                                     |
| Dashed line, hollow triangle | **Realization:** `B` implements or structurally satisfies `A`; the triangle points to the contract.                              | `TeamResource <\|.. TeamResources`                                  |
| Dashed arrow                 | **Dependency:** `A` uses, creates, or calls `B`; the arrow points to the dependency.                                             | `TeamResources ..> WorktreeWriter`                                  |
| Solid arrow                  | **Navigable association:** `A` holds or uses a reference to `B`.                                                                 | `TeamResources --> ValuesRepository`                                |
| Solid line, hollow diamond   | **Aggregation:** `A` groups/references `B`, which can exist independently of `A`; the diamond is on `A`.                         | `Resources o-- TeamResource`; `TeamResources o-- TeamResourceRules` |
| Solid line, filled diamond   | **Composition:** `B` is an exclusive part of `A` and cannot outlive it; the diamond is on `A`.                                   | None asserted in these diagrams.                                    |

The `<<factory>>`, `<<composition root>>`, and `<<external>>` labels are UML stereotypes, not arrows. A composition root is where objects are wired together; it does not imply a UML composition relationship. The labeled constructor associations in the resource diagrams show manual dependency injection. External-system dependency arrows are labeled with the resource and operation involved.

`Root` holds a `FileStore`, but the field is public and can be replaced when values reload, so the code does not establish an exclusive lifetime relationship. `WorktreeWriter` is a TypeScript `Pick` type, not a separately declared interface; `Worktree` satisfies it structurally. Rule objects likewise satisfy `TeamResourceRules` structurally.

`createResources(values)` is the **factory**: it constructs the resource instances and returns the `Resources` registry. `initApp` is the **composition root**: it creates `Root` and `ValuesRepository`, calls the factory, then stores the registry in `app.locals`. This is **manual dependency injection**, not a DI container. Handlers retrieve the registry through `resources(req)` rather than receiving it in their constructors. The grouped `OtherResources` node stands for the separately implemented classes listed in `src/resources/index.ts`; it is not a shared base class.

| Layer     | Folder                         | Knows about                                    | Does not know about                  |
| --------- | ------------------------------ | ---------------------------------------------- | ------------------------------------ |
| HTTP      | `src/app.ts`, `src/middleware` | Express, JWT, authz, the API lock              | Resources, git                       |
| Handlers  | `src/api`                      | `req`/`res`, `resources(req)`                  | Rules, FileStore, git                |
| Resources | `src/resources`                | Business rules, `ValuesRepository`, the editor | HTTP, `SessionUser`, file paths, git |
| Values    | `src/values`                   | Root, Worktree, file paths, commit and push    | Business rules                       |
| Storage   | `src/fileStore`, `src/git.ts`  | YAML files, git commands                       | Everything above                     |

### A write request, before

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
    S->>R: getSessionStack() → fileStore.set(record)
    H-->>C: 200
    M->>W: on 'finish': cleanSession → worktree removed
```

### A write request, after this decision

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

What changes:

- No worktree and no FileStore copy before the handler runs.
- The session middleware became `gateMiddleware`. It only rejects requests until Root is loaded, and writes while the API is locked.
- Checks read from Root, not from a copy, inside the callback once the worktree exists.
- The resource only says what to write. `ValuesRepository` creates the worktree, commits, pushes, updates Root and removes the worktree.
- A GET goes handler → resource → Root FileStore, without `req.otomi`.

### A write request, walked through

`POST /v2/teams/demo/builds`:

```text
handler    resources(req).builds.create(req.user.email, 'demo', req.body)
builds     values.commitAndPush(editor, (worktree) => this.write(worktree, this.newResource('demo', req.body)))
values     worktree created → callback:
builds       buildRules.checkNew: Tekton and Harbor enabled, names valid
             name not taken                                                  (reads from Root)
             build = toTeamObject('demo', body)                             (domain)
             worktree.write(build)
values     commit + push → Root FileStore updated → worktree removed
handler    res.json(build)
```

Each resource passes its own business rules to a `TeamResources`, in its own file:

```ts
// src/resources/services.ts
export const serviceRules: TeamResourceRules<AplServiceRequest> = {
  checkNew(service) {
    assertServiceNameNotReserved(service.metadata.name)
    assertMinLength('Service name', service.metadata.name, 2)
    assertMinLength('Secret name', service.spec.cname?.tlsSecretName, 2)
  },
  checkChange(name) {
    assertServiceNameNotReserved(name)
  },
}

// src/resources/index.ts
services: new TeamResources(values, 'AplTeamService', 'Service', serviceRules),
policies: new TeamResources(values, 'AplTeamPolicy', 'Policy'),
```

`TeamResources` holds what every Team Resource does: list, get, create, replace, patch, delete and the exists check. It runs `checkNew` before the exists check on a create, and `checkChange` on a replace or patch, both inside the callback. A rule only rejects a write; what gets written stays with `TeamResources`. A rule that reads platform settings gets that read passed in (`buildRules(isAppEnabled)`), so it can be tested without a repository.

`checkNew` gets the request and the team, so a rule can compare against the team's other resources, like `codeRepoRules` rejecting a repository URL the team already uses.

Handlers and `Resources` depend on the `TeamResource` interface (list, get, create, replace, patch, delete), not on a class. Three shapes implement it:

| Shape                                 | Used by                             | How                                                                                                                                                                   |
| ------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new TeamResources(..., rules)`       | netpols, services, builds, policies | Rules only                                                                                                                                                            |
| Subclass of `TeamResources`           | code repos, workloads               | Overrides only the methods that differ and inherits the rest. `CodeRepos` cleans up the request, then calls `super.create`, `super.replace` or `super.patch`          |
| Own class implementing `TeamResource` | sealed secrets                      | Not an APL object and different in almost every method, so a base class adds nothing. Plain values are sealed before the commit, because that reads the cluster's key |

A subclass never changes how `TeamResources` works. `TeamResources` calls none of its own public methods internally (it reads through a private lookup, not `get`), so overriding `get` can't change what an edit writes. The commit flow has no hooks: a subclass that needs its own commit calls `values.commitAndPush` itself and uses the protected building blocks `newResource`, `replacedResource` and `patchedResource`, which run the rules and the exists check. Only these and `values` are protected.

Resources outside a team, like teams and settings, don't implement `TeamResource`: their methods take no `teamId`, and each has its own shape (a team is deleted as a whole folder, settings are only read and edited). Each is its own class on `ValuesRepository`, like `Teams`. A shared base is only added once two of them have the same shape. `Users` is stored in Dex, not in git: it only reads the team names from `ValuesRepository` and never commits. `Settings` writes only the edited setting file; secret fields go to the `{settingId}-secrets` SealedSecret in `apl-secrets`. Changed values are sealed before the commit, and merged with the stored ciphertext inside it, so two edits can't drop each other's secrets. Git config is no longer changed through settings, only through `/v2/git` (`settings.migrateGit`).

What isn't stored in git is a resource too: `Kubernetes`, `CloudShells` and `Maintenance` call the cluster, `Session` and `Dashboard` only read. A value that several resources need, like an app's values or a stored setting, is a read on `ValuesRepository` (`getAppValues`, `getSetting`), not a call into another resource.

Workloads writes three files in one commit, so it overrides `create` like this:

```ts
async create(editor: string, teamId: string, request: AplWorkloadRequest): Promise<AplWorkloadResponse> {
  return this.values.commitAndPush(editor, async (worktree) => {
    const workload = withoutValues(this.newResource(teamId, request))
    await worktree.write(workload)
    await this.writeValues(worktree, teamId, workload.metadata.name, request.spec.values || '{}')
    await worktree.createEmptyFile(getTeamWorkloadValuesManagedFilePath(teamId, workload.metadata.name))
    return workload as AplWorkloadResponse
  })
}
```

It also overrides `get` (adds the values from their own file), `replace` and `patch` (write the values file only when the request has values) and `delete` (removes all three files in one commit).

### Decisions

| Topic                       | Decision                                                                                                                                                                                                                                 | Instead of                                                                                                                                         | Why                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who opens a write           | The resource method, and only when it writes to git. One use case is one commit                                                                                                                                                          | The session middleware, for every write method                                                                                                     | Writes that don't touch git, like Dex users, no longer get a worktree. One commit per use case is what the operator sees today                                                                                                                                                                                                                                                                        |
| Shape of a write            | `values.commitAndPush(editor, (worktree) => ...)`                                                                                                                                                                                        | A `UnitOfWork` class; opening and closing a worktree by hand                                                                                       | The name says what happens. Cleanup can't be forgotten, which is the leak we fixed in ADR 0003                                                                                                                                                                                                                                                                                                        |
| Root's FileStore            | Only `ValuesRepository` writes it: after a successful push, with the objects the callback wrote                                                                                                                                          | Every publish method calling `rootStack.fileStore.set` with its own list of records                                                                | One place. A record can't be left out of the list anymore                                                                                                                                                                                                                                                                                                                                             |
| Dex and Kubernetes calls    | In the resource, outside the callback, in today's order                                                                                                                                                                                  | Inside the callback                                                                                                                                | The worktree stays open only for git. No behaviour change during the refactor                                                                                                                                                                                                                                                                                                                         |
| Nesting                     | One callback per use case. A nested `commitAndPush` is not supported: it would make a second commit                                                                                                                                      | Joining the open worktree                                                                                                                          | No use case needs it today. Detecting it would need request context (`AsyncLocalStorage`), which we turned down                                                                                                                                                                                                                                                                                       |
| Checks before a write       | Inside the callback, after the worktree exists. The callback is a named method, so `create` reads as one line                                                                                                                            | Before `commitAndPush`                                                                                                                             | The check and the worktree's base then see the same pushes. Checked earlier, a write that lands in between is in the base, so git sees an update and silently overwrites it. Checked after, it is either seen (409/404) or conflicts on rebase (409). Git itself is unchanged                                                                                                                         |
| Files that aren't resources | `worktree.writeText(path, text)`, `worktree.deleteFile(path)` and `worktree.deleteDir(path)` are recorded and update Root's FileStore. `worktree.createEmptyFile(path)` is git only, like the managed workload values file today         | Callers writing through `worktree.git`                                                                                                             | Every write goes through the Worktree, so the FileStore update stays in one place. The method name says whether Root's FileStore gets the file                                                                                                                                                                                                                                                        |
| Reads inside a write        | Always from Root. The Worktree only writes                                                                                                                                                                                               | An overlay that reads its own writes; the old full FileStore copy per session                                                                      | No use case reads back what it wrote in the same request                                                                                                                                                                                                                                                                                                                                              |
| Wiring                      | Built once in `initApp`, kept in `app.locals.resources`                                                                                                                                                                                  | A DI container (tsyringe); module singletons                                                                                                       | Handlers are plain functions loaded per `operationId`, so a container would only be a service locator. Decorator metadata doesn't work under `tsx`. `app.locals` already holds `authz`, and tests pass fakes to `initApp`                                                                                                                                                                             |
| The editor                  | The user's email, passed explicitly as the first parameter of every write. The handler reads it from `req.user`                                                                                                                          | `AsyncLocalStorage`; a resource instance per request; the whole `SessionUser`                                                                      | Visible in every signature and easy to test. Resources don't depend on the auth model, only on who made the change                                                                                                                                                                                                                                                                                    |
| Split                       | One resource per resource type, v1 and v2                                                                                                                                                                                                | One per handler file; a few large domain groups                                                                                                    | Matches the resource kinds in the FileStore and the OpenAPI specs                                                                                                                                                                                                                                                                                                                                     |
| Shared steps and rules      | `TeamResources` with a `TeamResourceRules` object per resource (`checkNew`, `checkChange`). A resource with its own write steps extends `TeamResources` and overrides only what differs. Handlers depend on the `TeamResource` interface | Composition with a wrapper that forwards every method; a base class whose flow calls hooks; options like `minNameLength`; a list of rule functions | Most resources keep most of the shared behaviour, so a subclass only states what differs, where a wrapper repeats every method it doesn't change. Composition over inheritance is a guideline, not a law. The base calls no hooks and no public methods of its own, so a subclass can't change the commit flow. A list of rule functions needs rule types and a runner, and hides what each rule does |
| Dependencies of a resource  | Only `ValuesRepository`                                                                                                                                                                                                                  | Injecting other resources                                                                                                                          | High cohesion: a resource that gets another one only to read a value hides where that value lives                                                                                                                                                                                                                                                                                                     |
| API lock                    | Checked in `gateMiddleware` before every write, and again in `commitAndPush` before saving                                                                                                                                               | Only in `commitAndPush`                                                                                                                            | Checking only on save lets a team delete change Dex and then fail on git. The second check covers a git migration that starts while a write runs                                                                                                                                                                                                                                                      |
| Names                       | Plural, no suffix: `builds`, `aplServices`, `resources(req)`                                                                                                                                                                             | `BuildService`, `AplServiceService`                                                                                                                | "Service" is an APL resource. It keeps that one meaning                                                                                                                                                                                                                                                                                                                                               |

## Migration

Done in stacked PRs, one resource or group per PR:

1. **Netpols.** `ValuesRepository`, `Worktree`, `TeamResources`, `app.locals.resources`.
2. **The other v2 Team Resources:** policies, builds and services, then code repos, workloads and team sealed secrets.
3. **Teams, users and settings**, with namespace sealed secrets.
4. **The rest of `OtomiStack`.** The AI endpoints were removed. Apps, catalogs, v1 policies and the git migration moved, then the reads and the cluster calls.
5. **Root.** Extracted last: session and Root `OtomiStack`s shared the same fields, so splitting earlier needed state copied back and forth. Then `OtomiStack`, the sessions and `req.otomi` were deleted.

Until step 5, `OtomiStack` implemented a small `Root` interface, so old and new writes updated the same FileStore, and migrated routes skipped the session through a path list.

Tests moved with the resource. They aren't kept twice:

| Level                            | Tests                                                                                                                                            | With                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `ValuesRepository.commitAndPush` | Root updated after a save, not after nothing to commit, a throwing callback or a conflict; a conflict syncs Root; the worktree is always removed | Fakes for `Worktree` and Root. Git itself is covered by `git.test.ts` and the opt-in stress test, so CI needs no git binary |
| `TeamResources` and resources    | `AlreadyExists`, `NotExistError`, put versus patch, what gets written                                                                            | A fake `ValuesRepository` whose worktree records the writes                                                                 |
| Handlers and authz               | Route to resource, permissions                                                                                                                   | Fake resources passed to `initApp`                                                                                          |

## Considered Options

- **Split `OtomiStack` into a read class and a write class.** Small and safe, but it leaves two large classes with every resource mixed in.
- **A command queue with one writer per pod.** It removes push contention inside a pod. It's the biggest change, writes would wait on each other, and writes with Dex calls don't fit a pure command. With git-server at 1 CPU the load test showed no contention problem left to solve.
- **A DI container**, see the table. Reconsider if the wiring in `initApp` stops being one readable list.

## Consequences

- Root only learns about commits made outside the API (the operator, someone pushing to git) at the next periodic sync. A push that rebases onto such a commit updates Root with its own objects only, so until that sync a create can pass the exists check and overwrite a resource that is already in git. This already happened with `OtomiStack`; this ADR does not change it. Requesting a sync after a push that rebased onto foreign commits would shorten the window, but changes `src/git.ts` and is left for a separate decision.
- A write that fails in Dex after git, or in git after Dex, leaves the two out of step, as it does today. Fixing the order is a separate decision.
- Each write needs the editor passed in. A forgotten editor is a type error, not a commit without an author.
- A subclass depends on the protected building blocks of `TeamResources`. Changing those means checking every subclass. They stay few and run only checks, never writes.
- A callback must `await` every write. A write that isn't awaited can land after the commit and be lost. `@typescript-eslint/no-floating-promises` catches this in `src/resources` and `src/values`.
- v1 handlers use resources too. The v1 shapes, like policy specs keyed by name, are built in the resource, not in the handler.
