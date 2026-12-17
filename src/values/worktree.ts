import { readdir } from 'fs/promises'
import { join, relative } from 'path'
import { getResourceFilePath } from 'src/fileStore/file-map'
import { getWorktreeRepo, Git } from 'src/git'
import { AplKind, AplTeamObject } from 'src/otomi-models'
import { v4 as uuidv4 } from 'uuid'

/** Root's checkout lives here too: clearing it on a git config change makes Root clone again. */
export const GIT_WORKTREES_PATH = '/tmp/otomi/values'

/** What a resource may do in a write; git and change tracking stay with ValuesRepository. */
export type WorktreeWriter = Pick<
  Worktree,
  'write' | 'delete' | 'writeText' | 'createEmptyFile' | 'deleteFile' | 'deleteDir'
>

/** A temporary checkout of the Values Repository. Collects the files of one change. */
export class Worktree {
  /** File path → new content, or undefined when the file is deleted. */
  readonly changes = new Map<string, AplTeamObject | string | undefined>()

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
    await this.deleteFile(getResourceFilePath(kind, name, teamId))
  }

  /** For files that aren't resources, like workload values. Root's FileStore gets the text too. */
  async writeText(filePath: string, text: string): Promise<void> {
    await this.git.writeTextFile(filePath, text)
    this.changes.set(filePath, text)
  }

  /** Git only: Root's FileStore doesn't get the file. */
  async createEmptyFile(filePath: string): Promise<void> {
    await this.git.writeTextFile(filePath, '')
  }

  async deleteFile(filePath: string): Promise<void> {
    await this.git.removeFile(filePath)
    this.changes.set(filePath, undefined)
  }

  /** Root's FileStore drops every file in the folder. */
  async deleteDir(dir: string): Promise<void> {
    const entries = await readdir(join(this.git.path, dir), { recursive: true, withFileTypes: true })
    await this.git.removeDir(dir)
    for (const entry of entries.filter((e) => e.isFile())) {
      this.changes.set(relative(this.git.path, join(entry.parentPath, entry.name)), undefined)
    }
  }
}
