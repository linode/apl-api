import Debug from 'debug'
import { GitConflictError } from 'src/error'
import { getResourceFilePath } from 'src/fileStore/file-map'
import { AplKind, AplObject } from 'src/otomi-models'
import { getSanitizedErrorMessage } from 'src/utils'
import { Root } from './root'
import { Worktree, WorktreeWriter } from './worktree'

const debug = Debug('otomi:values')

/** The API's access to the Values Repository: reads come from Root, writes go through commitAndPush. See docs/adr/0004. */
export class ValuesRepository {
  // Root's git and FileStore are replaced on a git config change or a reload, so they are read on every call
  constructor(private root: Root) {}

  getTeamResource(kind: AplKind, teamId: string, name: string): AplObject | undefined {
    return this.root.fileStore.getTeamResource(kind, teamId, name)
  }

  getTeamResources(kind: AplKind, teamId: string): AplObject[] {
    return Array.from(this.root.fileStore.getTeamResourcesByKindAndTeamId(kind, teamId).values())
  }

  getAllTeamResources(kind: AplKind): AplObject[] {
    return Array.from(this.root.fileStore.getAllTeamResourcesByKind(kind).values())
  }

  getNamespaceResource(kind: AplKind, namespace: string, name: string): AplObject | undefined {
    return this.root.fileStore.getNamespaceResource(kind, name, namespace)
  }

  getNamespaceResources(kind: AplKind, namespace: string): AplObject[] {
    return Array.from(this.root.fileStore.getNamespaceResourcesByKind(kind, namespace).values())
  }

  getTeamIds(): string[] {
    return this.root.fileStore.getTeamIds()
  }

  isAppEnabled(name: string): boolean {
    return Boolean(this.root.fileStore.get(getResourceFilePath('AplApp', name))?.spec?.enabled)
  }

  /** Writes one change in a new worktree as one commit, and updates Root once it is pushed. */
  async commitAndPush<T>(editor: string, write: (worktree: WorktreeWriter) => Promise<T>): Promise<T> {
    const worktree = await Worktree.create(this.root.git)
    try {
      const result = await write(worktree)
      if (await this.save(worktree, editor)) this.updateRoot(worktree.changes)
      return result
    } finally {
      await this.root.git.removeWorktree(worktree.git.path)
    }
  }

  /** A conflict means git holds changes Root doesn't have yet, so Root syncs before the user retries. */
  private async save(worktree: Worktree, editor: string): Promise<boolean> {
    try {
      return await worktree.git.save(editor)
    } catch (e) {
      if (e instanceof GitConflictError) {
        await this.root
          .requestSync()
          .catch((err) => debug(`Sync after conflict failed: ${getSanitizedErrorMessage(err)}`))
      }
      e.message = getSanitizedErrorMessage(e)
      throw e
    }
  }

  private updateRoot(changes: Worktree['changes']): void {
    for (const [filePath, content] of changes) {
      if (content) this.root.fileStore.set(filePath, content)
      else this.root.fileStore.delete(filePath)
    }
    this.root.reloadAfterPublish()
  }
}
