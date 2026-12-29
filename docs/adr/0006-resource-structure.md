# ADR: One Resource per Resource Type, with Shared Team Resource Steps

- **Status:** Proposed
- **Date:** 2026-12-29
- **Decision owners:** APL engineering
- **Scope:** `src/resources`
- **Part of:** [ADR 0004](0004-resources-and-values-repository.md)

## Context

`OtomiStack` held the business rules of every resource in one class. Writes for the same kind of Team Resource repeated the same steps: check that it exists, build the object, save, deploy. The rules that differ per resource (reserved names, minimum lengths, apps that must be enabled) were mixed into those steps.

## Decision

### One resource per resource type

Each resource type, v1 and v2, is one resource in `src/resources`. This matches the resource kinds in the FileStore and the OpenAPI specs, so a reader looking for the rules of a build opens `builds.ts`.

### Team Resources share their steps and only add their own rules

`TeamResources` holds what every Team Resource does: list, get, create, replace, patch, delete and the exists check. A resource's own rules are passed in as a `TeamResourceRules` object:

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
aplServices: new TeamResources(values, 'AplTeamService', 'Service', serviceRules),
```

`checkNew` runs before the exists check on a create, and `checkChange` on a replace or patch. A rule only rejects a write; what gets written stays with `TeamResources`. A rule that reads platform settings gets that read passed in, like `buildRules(isAppEnabled)`, so it can be tested without a repository. Netpols, services and builds need nothing more than their rules.

### A resource with its own write steps extends `TeamResources`

Code repos, workloads and policies extend `TeamResources` and override only what differs. `Workloads` writes three files in one commit, and `Policies` adds the v1 shapes keyed by policy name. Most resources keep most of the shared behaviour, so a subclass only states what differs, where a wrapper would have to forward every method it doesn't change.

A subclass can't change how `TeamResources` works. `TeamResources` calls none of its own public methods internally and has no hooks in its commit flow. A subclass that needs its own commit calls `values.commitAndPush` itself and uses the protected building blocks `newResource`, `replacedResource` and `patchedResource`, which run the rules and the exists check.

### Sealed secrets implement the interface on their own

Handlers depend on the `TeamResource` interface, not on a class. Sealed secrets implement it in their own class: they aren't an APL object and differ in almost every method. Plain values are sealed before the commit, because that reads the cluster's key.

### Other resources are their own classes

Resources outside a team (`Teams`, `Users`, `Settings`, `Apps`, `Catalogs`, `NamespaceSealedSecrets`) and resources that aren't stored in git (`Kubernetes`, `CloudShells`, `Maintenance`, `Session`, `Dashboard`) each have their own shape. A shared base is only added once two of them have the same shape.

### A resource depends only on `ValuesRepository`

A resource never gets another resource injected. A value that several resources need, like an app's values or a stored setting, is a read on `ValuesRepository` (`getAppValues`, `getSetting`). A resource that gets another one only to read a value hides where that value lives.

### Names are plural, without a suffix

Resources are named `netpols`, `builds` and `aplServices`, not `BuildService`. "Service" is an APL resource, and it keeps that one meaning.

## Consequences

- A subclass depends on the protected building blocks of `TeamResources`. Changing those means checking every subclass. They stay few and run only checks, never writes.
- The v1 shapes, like policy specs keyed by name, are built in the resource, not in the handler.
