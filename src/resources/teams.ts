import { cloneDeep, merge, omit } from 'lodash'
import { listDexPasswords, updateDexPassword, withDexGroupLock } from 'src/clients/dexClient'
import { AlreadyExists, NotExistError, ValidationError } from 'src/error'
import {
  AplTeamSettingsRequest,
  AplTeamSettingsResponse,
  buildTeamObject,
  DeepPartial,
  TeamSelfService,
  toTeamObject,
} from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'
import { WorktreeWriter } from 'src/values/worktree'

type Request = AplTeamSettingsRequest
type Response = AplTeamSettingsResponse

const kind = 'AplTeamSettingSet'
// The settings file is named after its kind; the team name is in its path.
const settings = 'settings'

function assertTeamName(name: string): void {
  if (name.length < 3) throw new ValidationError('Team name must be at least 3 characters long')
  if (name.length > 9) throw new ValidationError('Team name must not exceed 9 characters')
}

function withoutPassword(team: Response): Response {
  return { ...team, spec: omit(team.spec, 'password') } as Response
}

async function removeTeamFromDexUsers(name: string): Promise<void> {
  const teamGroup = `team-${name}`
  await withDexGroupLock(async () => {
    const members = (await listDexPasswords()).filter((p) => p.groups.includes(teamGroup))
    for (const member of members) {
      await updateDexPassword({ email: member.email, newGroups: member.groups.filter((g) => g !== teamGroup) })
    }
  })
}

/** A team is its settings file. Deleting a team removes everything in its folder. */
export class Teams {
  constructor(private values: ValuesRepository) {}

  list(): Response[] {
    return this.values
      .getTeamIds()
      .filter((name) => name !== 'admin')
      .map((name) => this.values.getTeamResource(kind, name, settings) as Response | undefined)
      .filter((team): team is Response => Boolean(team))
      .map(withoutPassword)
  }

  /** Every team folder, admin included. */
  ids(): string[] {
    return this.values.getTeamIds()
  }

  /** What the team's members may change themselves. */
  selfServiceFlags(name: string): TeamSelfService | undefined {
    return (this.values.getTeamResource(kind, name, settings) as Response | undefined)?.spec.selfService
  }

  get(name: string): Response {
    return withoutPassword(this.stored(name))
  }

  async create(editor: string, request: Request): Promise<Response> {
    const { name } = request.metadata
    assertTeamName(name)
    return this.values.commitAndPush(editor, (worktree) => {
      if (this.values.getTeamResource(kind, name, settings)) throw new AlreadyExists('Team name already exists')
      return this.write(worktree, toTeamObject(name, request) as Response)
    })
  }

  async replace(editor: string, name: string, request: Request): Promise<Response> {
    return this.values.commitAndPush(editor, (worktree) => {
      const team = this.stored(name)
      return this.write(worktree, buildTeamObject(team, { ...team.spec, ...request.spec }) as Response)
    })
  }

  async patch(editor: string, name: string, request: DeepPartial<Request>): Promise<Response> {
    return this.values.commitAndPush(editor, (worktree) => {
      const team = this.stored(name)
      return this.write(worktree, buildTeamObject(team, merge(cloneDeep(team.spec), request.spec)) as Response)
    })
  }

  /** Dex is updated first, so a Dex failure leaves the team in place and a retry is safe. */
  async delete(editor: string, name: string): Promise<void> {
    this.stored(name)
    await removeTeamFromDexUsers(name)
    await this.values.commitAndPush(editor, (worktree) => worktree.deleteDir(`env/teams/${name}`))
  }

  private stored(name: string): Response {
    const team = this.values.getTeamResource(kind, name, settings)
    if (!team) throw new NotExistError(`Team ${name} not found`)
    return team as Response
  }

  private async write(worktree: WorktreeWriter, team: Response): Promise<Response> {
    await worktree.write(team)
    return withoutPassword(team)
  }
}
