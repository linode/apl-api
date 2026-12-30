import { cloneDeep, merge } from 'lodash'
import { AlreadyExists, NotExistError } from 'src/error'
import {
  AplKind,
  AplRequestObject,
  AplResponseObject,
  AplTeamObject,
  buildTeamObject,
  DeepPartial,
  toTeamObject,
} from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'
import { WorktreeWriter } from 'src/values/worktree'

/** The business rules of one resource type. Each check throws to reject the write. */
export interface TeamResourceRules<Request> {
  checkNew?(request: Request, teamId: string): void
  checkChange?(name: string): void
}

/** What handlers can do with a Team Resource. Resources with their own write steps implement it by wrapping TeamResources. */
export interface TeamResource<Request extends AplRequestObject, Response extends AplResponseObject> {
  listForTeam(teamId: string): Response[]
  listAll(): Response[]
  get(teamId: string, name: string): Response
  create(editor: string, teamId: string, request: Request): Promise<Response>
  replace(editor: string, teamId: string, name: string, request: Request): Promise<Response>
  patch(editor: string, teamId: string, name: string, request: DeepPartial<Request>): Promise<Response>
  delete(editor: string, teamId: string, name: string): Promise<void>
}

/** The steps every Team Resource shares. A resource's own rules come in as TeamResourceRules; see docs/adr/0004. */
export class TeamResources<
  Request extends AplRequestObject,
  Response extends AplResponseObject,
> implements TeamResource<Request, Response> {
  constructor(
    protected values: ValuesRepository,
    private kind: AplKind,
    private label: string,
    private rules: TeamResourceRules<Request> = {},
  ) {}

  listForTeam(teamId: string): Response[] {
    return this.values.getTeamResources(this.kind, teamId) as Response[]
  }

  listAll(): Response[] {
    return this.values.getAllTeamResources(this.kind) as Response[]
  }

  get(teamId: string, name: string): Response {
    return this.stored(teamId, name)
  }

  /** Checks run inside the callback, so they see every change the worktree is based on. */
  async create(editor: string, teamId: string, request: Request): Promise<Response> {
    return this.values.commitAndPush(editor, (worktree) => this.write(worktree, this.newResource(teamId, request)))
  }

  async replace(editor: string, teamId: string, name: string, request: Request): Promise<Response> {
    return this.values.commitAndPush(editor, (worktree) =>
      this.write(worktree, this.replacedResource(teamId, name, request)),
    )
  }

  async patch(editor: string, teamId: string, name: string, request: DeepPartial<Request>): Promise<Response> {
    return this.values.commitAndPush(editor, (worktree) =>
      this.write(worktree, this.patchedResource(teamId, name, request)),
    )
  }

  async delete(editor: string, teamId: string, name: string): Promise<void> {
    await this.values.commitAndPush(editor, (worktree) => worktree.delete(this.kind, teamId, name))
  }

  protected newResource(teamId: string, request: Request): AplTeamObject {
    this.rules.checkNew?.(request, teamId)
    this.assertNew(teamId, request.metadata.name)
    return { ...toTeamObject(teamId, request), kind: this.kind }
  }

  /** Subclasses may override get, so the shared steps read through this instead. */
  private stored(teamId: string, name: string): Response {
    const resource = this.values.getTeamResource(this.kind, teamId, name)
    if (!resource) throw new NotExistError(`${this.label} ${name} not found in team ${teamId}`)
    return resource as Response
  }

  private assertNew(teamId: string, name: string): void {
    if (this.values.getTeamResource(this.kind, teamId, name))
      throw new AlreadyExists(`${this.label} name already exists`)
  }

  protected replacedResource(teamId: string, name: string, request: Request): AplTeamObject {
    this.rules.checkChange?.(name)
    const existing = this.stored(teamId, name)
    return buildTeamObject(existing, { ...existing.spec, ...request.spec })
  }

  protected patchedResource(teamId: string, name: string, request: DeepPartial<Request>): AplTeamObject {
    this.rules.checkChange?.(name)
    const existing = this.stored(teamId, name)
    return buildTeamObject(existing, merge(cloneDeep(existing.spec), request.spec))
  }

  private async write(worktree: WorktreeWriter, resource: AplTeamObject): Promise<Response> {
    await worktree.write(resource)
    return resource as Response
  }
}
