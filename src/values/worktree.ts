import { join } from 'path'
import { getResourceFilePath } from 'src/fileStore/file-map'
import { getWorktreeRepo, Git } from 'src/git'
import { AplKind, AplTeamObject } from 'src/otomi-models'
import { v4 as uuidv4 } from 'uuid'

/** Root's checkout lives here too: clearing it on a git config change makes Root clone again. */
export const GIT_WORKTREES_PATH = '/tmp/otomi/values'

/** What a resource may do in a write; git and change tracking stay with ValuesRepository. */
export type WorktreeWriter = Pick<Worktree, 'write' | 'delete'>

/** A temporary checkout of the Values Repository. Collects the files of one change. */
export class Worktree {
  /** File path → new content, or undefined when the file is deleted. */
  readonly changes = new Map<string, AplTeamObject | undefined>()

  private constructor(readonly git: Git) {}

  static async create(root: Git): Promise<Worktree> {
    return new Worktree(await getWorktreeRepo(root, join(GIT_WORKTREES_PATH, uuidv4())))
  }

  async write(resource: AplTeamObject): Promise<void> {
    const filePath = getResourceFilePath(
      resource.kind,
      resource.metadata.name,
      resource.metadata.labels['apl.io/teamId'],
    )
    await this.git.writeFile(filePath, resource)
    this.changes.set(filePath, resource)
  }

  async delete(kind: AplKind, teamId: string, name: string): Promise<void> {
    const filePath = getResourceFilePath(kind, name, teamId)
    await this.git.removeFile(filePath)
    this.changes.set(filePath, undefined)
  }
}
