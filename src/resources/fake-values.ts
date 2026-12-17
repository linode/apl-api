import { FileStore } from 'src/fileStore/file-store'
import { AplKind, AplTeamObject } from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'

/** Reads from a FileStore and records what each commitAndPush would write, without git. */
export function fakeValues(fileStore: FileStore) {
  const commits: { editor: string; written: AplTeamObject[]; deleted: string[][] }[] = []
  const hooks = { worktreeCreated: () => {} }
  const values = {
    getTeamResource: (kind, teamId, name) => fileStore.getTeamResource(kind, teamId, name),
    getTeamResources: (kind, teamId) => Array.from(fileStore.getTeamResourcesByKindAndTeamId(kind, teamId).values()),
    getAllTeamResources: (kind) => Array.from(fileStore.getAllTeamResourcesByKind(kind).values()),
    commitAndPush: async (editor, write) => {
      const commit = { editor, written: [] as AplTeamObject[], deleted: [] as string[][] }
      const worktree = {
        write: async (resource: AplTeamObject) => void commit.written.push(resource),
        delete: async (kind: AplKind, teamId: string, name: string) => void commit.deleted.push([kind, teamId, name]),
      }
      hooks.worktreeCreated()
      const result = await write(worktree)
      commits.push(commit)
      return result
    },
  } as ValuesRepository
  return { values, commits, hooks }
}
