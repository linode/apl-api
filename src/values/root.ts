import type { FileStore } from 'src/fileStore/file-store'
import type { Git } from 'src/git'

/** The API's clone of the Values Repository. Still implemented by OtomiStack. */
export interface Root {
  readonly git: Git
  readonly fileStore: FileStore
  readonly locked: boolean
  requestSync(): Promise<void>
  reloadAfterPublish(): void
}
