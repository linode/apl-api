import { FileStore } from 'src/fileStore/file-store'
import { AplKind, AplObject } from 'src/otomi-models'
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
}

/** Reads from a FileStore and records what each commitAndPush would write, without git. */
export function fakeValues(fileStore: FileStore) {
  const commits: FakeCommit[] = []
  const hooks = { worktreeCreated: () => {} }
  const values = {
    getTeamResource: (kind, teamId, name) => fileStore.getTeamResource(kind, teamId, name),
    getTeamResources: (kind, teamId) => Array.from(fileStore.getTeamResourcesByKindAndTeamId(kind, teamId).values()),
    getTeamIds: () => fileStore.getTeamIds(),
    getPlatformResource: (kind, name) => fileStore.getPlatformResource(kind, name),
    getPlatformResources: (kind) => Array.from(fileStore.getPlatformResourcesByKind(kind).values()),
    getNamespaceResource: (kind, namespace, name) => fileStore.getNamespaceResource(kind, name, namespace),
    getNamespaceResources: (kind, namespace) =>
      Array.from(fileStore.getNamespaceResourcesByKind(kind, namespace).values()),
    getAllTeamResources: (kind) => Array.from(fileStore.getAllTeamResourcesByKind(kind).values()),
    commitAndPush: async (editor, write) => {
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
    },
  } as ValuesRepository
  return { values, commits, hooks }
}
