import { readdir } from 'fs/promises'
import { join, relative } from 'path'
import { getNamespaceResourceFilePath, getResourceFilePath } from 'src/fileStore/file-map'
import { getWorktreeRepo, Git } from 'src/git'
import { AplKind, AplObject } from 'src/otomi-models'
import { v4 as uuidv4 } from 'uuid'

/** Root's checkout lives here too: clearing it on a git config change makes Root clone again. */
export const GIT_WORKTREES_PATH = '/tmp/otomi/values'

/** What a resource may do in a write; git and change tracking stay with ValuesRepository. */
export type WorktreeWriter = Pick<
  Worktree,
  | 'write'
  | 'delete'
  | 'writeInNamespace'
  | 'deleteInNamespace'
  | 'writeText'
  | 'createEmptyFile'
  | 'deleteFile'
  | 'deleteDir'
>

/** A temporary checkout of the Values Repository. Collects the files of one change. */
export class Worktree {
  /** File path → new content, or undefined when the file is deleted. */
  readonly changes = new Map<string, AplObject | string | undefined>()

  private constructor(readonly git: Git) {}

  static async create(root: Git): Promise<Worktree> {
    return new Worktree(await getWorktreeRepo(root, join(GIT_WORKTREES_PATH, uuidv4())))
  }

  async write(resource: AplObject): Promise<void> {
    const teamId = resource.metadata.labels?.['apl.io/teamId']
    await this.writeAt(getResourceFilePath(resource.kind, resource.metadata.name, teamId), resource)
  }

  async delete(kind: AplKind, teamId: string, name: string): Promise<void> {
    await this.deleteFile(getResourceFilePath(kind, name, teamId))
  }

  async writeInNamespace(kind: AplKind, namespace: string, resource: AplObject): Promise<void> {
    await this.writeAt(getNamespaceResourceFilePath(kind, resource.metadata.name, namespace), resource)
  }

  async deleteInNamespace(kind: AplKind, namespace: string, name: string): Promise<void> {
    await this.deleteFile(getNamespaceResourceFilePath(kind, name, namespace))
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

  private async writeAt(filePath: string, resource: AplObject): Promise<void> {
    await this.git.writeFile(filePath, resource)
    this.changes.set(filePath, resource)
  }
}
