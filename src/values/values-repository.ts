import Debug from 'debug'
import { ApiLockedError, GitConflictError } from 'src/error'
import { Git } from 'src/git'
import { getResourceFilePath, getSettingsFileMaps } from 'src/fileStore/file-map'
import { AplKind, AplObject, Core, GitConfig } from 'src/otomi-models'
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

  getPlatformResource(kind: AplKind, name: string): AplObject | undefined {
    return this.root.fileStore.getPlatformResource(kind, name)
  }

  getPlatformResources(kind: AplKind): AplObject[] {
    return Array.from(this.root.fileStore.getPlatformResourcesByKind(kind).values())
  }

  getNamespacesWithSealedSecrets(): string[] {
    return this.root.fileStore.getNamespacesWithSealedSecrets()
  }

  getCore(): Core {
    return this.root.getCore()
  }

  /** Root has its values loaded, and isn't locked by a git migration. */
  get status(): { loaded: boolean; locked: boolean } {
    return { loaded: this.root.isLoaded, locked: this.root.locked }
  }

  /** The commit Root serves, and whether its checkout is corrupt. */
  get head(): { commitSha: string; corrupt: boolean } {
    return { commitSha: this.root.git.commitSha, corrupt: this.root.git.corrupt }
  }

  getTeamIds(): string[] {
    return this.root.fileStore.getTeamIds()
  }

  /** The values stored for a platform app. */
  getAppValues(name: string): Record<string, any> | undefined {
    return this.root.fileStore.get(getResourceFilePath('AplApp', name))?.spec
  }

  isAppEnabled(name: string): boolean {
    return Boolean(this.getAppValues(name)?.enabled)
  }

  /** A platform setting as stored, so without its secrets. */
  getSetting(settingId: string): Record<string, any> | undefined {
    const fileMap = getSettingsFileMaps('').get(settingId)
    return fileMap && this.getPlatformResources(fileMap.kind)[0]?.spec
  }

  get gitConfig(): GitConfig {
    return this.root.gitConfig
  }

  async testRemote(gitConfig: GitConfig): Promise<boolean> {
    return this.root.git.testRemoteConnection(gitConfig)
  }

  /** Commits the change and pushes it to the new remote only. Root follows once useGitConfig switches it. */
  async commitToNewRemote(
    editor: string,
    gitConfig: GitConfig,
    write: (worktree: WorktreeWriter) => Promise<void>,
  ): Promise<void> {
    const worktree = await Worktree.create(this.root.git)
    try {
      await write(worktree)
      await worktree.git.commit(editor)
      await worktree.git.pushToNewRemote(gitConfig)
    } catch (e) {
      e.message = getSanitizedErrorMessage(e)
      throw e
    } finally {
      await this.removeWorktree(worktree)
    }
  }

  async useGitConfig(gitConfig: GitConfig): Promise<void> {
    this.root.gitConfig = gitConfig
    await this.root.refreshGitClient()
  }

  /** Writes one change in a new worktree as one commit, and updates Root once it is pushed. */
  async commitAndPush<T>(editor: string, write: (worktree: WorktreeWriter) => Promise<T>): Promise<T> {
    const worktree = await Worktree.create(this.root.git)
    try {
      const base = (await worktree.git.getCommitSha()).trim()
      const result = await write(worktree)
      if (this.root.locked) throw new ApiLockedError()
      if (await this.save(worktree, editor)) this.updateRoot(worktree.changes)
      else if (base !== this.latestSha()) throw new GitConflictError('The checks read a newer Root than the worktree')
      return result
    } finally {
      await this.removeWorktree(worktree)
    }
  }

  private async removeWorktree(worktree: Worktree): Promise<void> {
    await this.root.git
      .removeWorktree(worktree.git.path)
      .catch((e) => debug(`Removing worktree failed: ${getSanitizedErrorMessage(e)}`))
  }

  /** Root's checks may have seen commits the worktree lacks; with nothing to commit, that would hide a lost write. */
  private latestSha(): string | undefined {
    return (Git.latestSha ?? this.root.git.commitSha)?.trim()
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
      if (content !== undefined) this.root.fileStore.set(filePath, content)
      else this.root.fileStore.delete(filePath)
    }
    this.root.reloadAfterPublish()
  }
}
