# ADR: Resources Wired in `initApp`, Editor Passed Explicitly

- **Status:** Proposed
- **Date:** 2026-12-29
- **Decision owners:** APL engineering
- **Scope:** `initApp` in `src/app.ts`, `src/resources/index.ts`, the handlers in `src/api`
- **Part of:** [ADR 0004](0004-resources-and-values-repository.md)

## Context

Handlers are plain functions that `express-openapi` loads per `operationId`. With `OtomiStack` they reached the business logic through `req.otomi`, set by the session middleware, and the session stack knew its editor. Without sessions, handlers need another way to reach the resources, and every commit still needs an author.

## Decision

### Resources are built once in `initApp`

`initApp` creates `Root` and the `ValuesRepository`, and `createResources(values)` builds every resource once. The result is kept in `app.locals.resources`, and handlers reach it through `resources(req)`.

A DI container like tsyringe adds little here. Handlers are loaded per `operationId`, so a container would only be used to look things up, and its decorator metadata doesn't work under `tsx`. `app.locals` already holds `authz`, and tests pass fake resources to `initApp`.

### The editor is passed explicitly

Every write takes the editor, the user's email, as its first parameter. The handler reads it from `req.user`. The editor is visible in every signature and easy to test, and resources only know who made the change, not the auth model.

```ts
// src/api/v2/teams/{teamId}/netpols.ts
export const createAplNetpol = async (req: OpenApiRequestExt, res: Response): Promise<void> => {
  const { teamId } = req.params
  const v = await resources(req).netpols.create(req.user.email, teamId, req.body as AplNetpolRequest)
  res.json(v)
}
```

## Consequences

- A forgotten editor is a type error, not a commit without an author.
- Reconsider a DI container if the list in `createResources` stops being one readable list.
