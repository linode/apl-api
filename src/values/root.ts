import type { FileStore } from 'src/fileStore/file-store'
import type { Git } from 'src/git'
import type { Core, GitConfig } from 'src/otomi-models'

/** The API's clone of the Values Repository. Still implemented by OtomiStack. */
export interface Root {
  readonly git: Git
  readonly fileStore: FileStore
  readonly locked: boolean
  gitConfig: GitConfig
  requestSync(): Promise<void>
  reloadAfterPublish(): void
  /** core.yaml: the namespaces and apps of the platform. */
  getCore(): Core
  /** Clones again when gitConfig points to another repository or branch. */
  refreshGitClient(): Promise<void>
}
