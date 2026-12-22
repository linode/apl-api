import { getResourceFilePath, getSettingsFileMaps } from 'src/fileStore/file-map'
import { FileStore } from 'src/fileStore/file-store'
import { AplKind, AplObject, Core, GitConfig } from 'src/otomi-models'
import { WorktreeWriter } from 'src/values/worktree'
import { ValuesRepository } from 'src/values/values-repository'

interface FakeCommit {
  editor: string
  written: AplObject[]
  deleted: string[][]
  writtenInNamespace: [string, AplObject][]
  deletedInNamespace: string[][]
  texts: Record<string, string>
  emptyFiles: string[]
  deletedFiles: string[]
  deletedDirs: string[]
  /** Set when the commit went to a new remote, in a git migration. */
  pushedTo?: GitConfig
}

/** Root state that doesn't come from the FileStore. */
interface FakeRoot {
  core?: Partial<Core>
  commitSha?: string
  gitConfig?: GitConfig
}

/** Reads from a FileStore and records what each commitAndPush would write, without git. */
export function fakeValues(fileStore: FileStore, root: FakeRoot = {}) {
  const commits: FakeCommit[] = []
  const hooks = { worktreeCreated: () => {} }
  const usedGitConfigs: GitConfig[] = []

  async function record<T>(
    editor: string,
    write: (worktree: WorktreeWriter) => Promise<T>,
    pushedTo?: GitConfig,
  ): Promise<T> {
    const commit: FakeCommit = {
      editor,
      written: [],
      deleted: [],
      writtenInNamespace: [],
      deletedInNamespace: [],
      texts: {},
      emptyFiles: [],
      deletedFiles: [],
      deletedDirs: [],
      ...(pushedTo && { pushedTo }),
    }
    const worktree = {
      write: async (resource: AplObject) => void commit.written.push(resource),
      delete: async (kind: AplKind, teamId: string, name: string) => void commit.deleted.push([kind, teamId, name]),
      writeInNamespace: async (kind: AplKind, namespace: string, resource: AplObject) =>
        void commit.writtenInNamespace.push([namespace, resource]),
      deleteInNamespace: async (kind: AplKind, namespace: string, name: string) =>
        void commit.deletedInNamespace.push([kind, namespace, name]),
      writeText: async (filePath: string, text: string) => void (commit.texts[filePath] = text),
      createEmptyFile: async (filePath: string) => void commit.emptyFiles.push(filePath),
      deleteFile: async (filePath: string) => void commit.deletedFiles.push(filePath),
      deleteDir: async (dir: string) => void commit.deletedDirs.push(dir),
    }
    hooks.worktreeCreated()
    const result = await write(worktree)
    commits.push(commit)
    return result
  }

  const values = {
    getTeamResource: (kind, teamId, name) => fileStore.getTeamResource(kind, teamId, name),
    getTeamResources: (kind, teamId) => Array.from(fileStore.getTeamResourcesByKindAndTeamId(kind, teamId).values()),
    getTeamIds: () => fileStore.getTeamIds(),
    getCore: () => ({ adminApps: [], teamApps: [], ...root.core }) as Core,
    head: { commitSha: root.commitSha ?? 'head', corrupt: false },
    getNamespacesWithSealedSecrets: () => fileStore.getNamespacesWithSealedSecrets(),
    getPlatformResource: (kind, name) => fileStore.getPlatformResource(kind, name),
    getPlatformResources: (kind) => Array.from(fileStore.getPlatformResourcesByKind(kind).values()),
    getAppValues: (name) => fileStore.get(getResourceFilePath('AplApp', name))?.spec,
    isAppEnabled: (name) => Boolean(fileStore.get(getResourceFilePath('AplApp', name))?.spec?.enabled),
    getSetting: (settingId) => {
      const fileMap = getSettingsFileMaps('').get(settingId)
      return fileMap && Array.from(fileStore.getPlatformResourcesByKind(fileMap.kind).values())[0]?.spec
    },
    getNamespaceResource: (kind, namespace, name) => fileStore.getNamespaceResource(kind, name, namespace),
    getNamespaceResources: (kind, namespace) =>
      Array.from(fileStore.getNamespaceResourcesByKind(kind, namespace).values()),
    getAllTeamResources: (kind) => Array.from(fileStore.getAllTeamResourcesByKind(kind).values()),
    commitAndPush: (editor, write) => record(editor, write),
    gitConfig: root.gitConfig,
    commitToNewRemote: (editor, gitConfig, write) => record(editor, write, gitConfig),
    useGitConfig: async (gitConfig) => void usedGitConfigs.push(gitConfig),
  } as ValuesRepository
  return { values, commits, hooks, usedGitConfigs }
}
