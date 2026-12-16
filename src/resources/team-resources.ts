import { cloneDeep, merge } from 'lodash'
import { AlreadyExists, NotExistError, ValidationError } from 'src/error'
import { getResourceFilePath } from 'src/fileStore/file-map'
import {
  AplKind,
  AplRequestObject,
  AplResponseObject,
  AplTeamObject,
  buildTeamObject,
  DeepPartial,
  SessionUser,
  toTeamObject,
} from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'
import { WorktreeWriter } from 'src/values/worktree'

/** The steps every Team Resource shares. Resources with extra rules wrap one; see docs/adr/0004. */
export class TeamResources<Request extends AplRequestObject, Response extends AplResponseObject> {
  constructor(
    private values: ValuesRepository,
    private kind: AplKind,
    private label: string,
    private options: { minNameLength?: number } = {},
  ) {}

  listForTeam(teamId: string): Response[] {
    return this.values.getTeamResources(this.kind, teamId) as Response[]
  }

  listAll(): Response[] {
    return this.values.getAllTeamResources(this.kind) as Response[]
  }

  get(teamId: string, name: string): Response {
    const resource = this.values.getTeamResource(this.kind, teamId, name)
    if (!resource) throw new NotExistError(`${this.label} ${name} not found in team ${teamId}`)
    return resource as Response
  }

  assertNew(teamId: string, name: string): void {
    if (this.values.getTeamResource(this.kind, teamId, name))
      throw new AlreadyExists(`${this.label} name already exists`)
  }

  /** Checks run inside the callback, so they see every change the worktree is based on. */
  async create(user: SessionUser, teamId: string, request: Request): Promise<Response> {
    return this.values.commitAndPush(user.email, (worktree) => this.write(worktree, this.newResource(teamId, request)))
  }

  async replace(user: SessionUser, teamId: string, name: string, request: Request): Promise<Response> {
    return this.values.commitAndPush(user.email, (worktree) =>
      this.write(worktree, this.replacedResource(teamId, name, request)),
    )
  }

  async patch(user: SessionUser, teamId: string, name: string, request: DeepPartial<Request>): Promise<Response> {
    return this.values.commitAndPush(user.email, (worktree) =>
      this.write(worktree, this.patchedResource(teamId, name, request)),
    )
  }

  async delete(user: SessionUser, teamId: string, name: string): Promise<void> {
    const filePath = getResourceFilePath(this.kind, name, teamId)
    await this.values.commitAndPush(user.email, (worktree) => worktree.delete(filePath))
  }

  private newResource(teamId: string, request: Request): AplTeamObject {
    this.assertNameLength(request.metadata.name)
    this.assertNew(teamId, request.metadata.name)
    return toTeamObject(teamId, request)
  }

  private assertNameLength(name: string): void {
    const { minNameLength = 0 } = this.options
    if (name.length < minNameLength)
      throw new ValidationError(`${this.label} name must be at least ${minNameLength} characters long`)
  }

  private replacedResource(teamId: string, name: string, request: Request): AplTeamObject {
    const existing = this.get(teamId, name)
    return buildTeamObject(existing, { ...existing.spec, ...request.spec })
  }

  private patchedResource(teamId: string, name: string, request: DeepPartial<Request>): AplTeamObject {
    const existing = this.get(teamId, name)
    return buildTeamObject(existing, merge(cloneDeep(existing.spec), request.spec))
  }

  private async write(worktree: WorktreeWriter, resource: AplTeamObject): Promise<Response> {
    await worktree.write(resource)
    return resource as Response
  }
}
