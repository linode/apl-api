import { omit } from 'lodash'
import { getTeamWorkloadValuesFilePath, getTeamWorkloadValuesManagedFilePath } from 'src/fileStore/file-map'
import { AplTeamObject, AplWorkloadRequest, AplWorkloadResponse, DeepPartial, WorkloadName } from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'
import { WorktreeWriter } from 'src/values/worktree'
import { TeamResources } from './team-resources'

function withoutValues(workload: AplTeamObject): AplTeamObject {
  return { ...workload, spec: omit(workload.spec, 'values') }
}

/** A workload's Helm values live in their own file, next to an empty marker that apl-core manages. */
export class Workloads extends TeamResources<AplWorkloadRequest, AplWorkloadResponse> {
  constructor(values: ValuesRepository) {
    super(values, 'AplTeamWorkload', 'Workload')
  }

  /** Every workload's name and namespace, for the console's pickers. */
  names(): WorkloadName[] {
    return this.listAll().map(({ metadata }) => {
      const teamId = metadata.labels['apl.io/teamId']
      return { metadata: { name: metadata.name, namespace: teamId ? `team-${teamId}` : undefined } }
    })
  }

  get(teamId: string, name: string): AplWorkloadResponse {
    const workload = super.get(teamId, name)
    const helmValues = this.values.getTeamResource('AplTeamWorkloadValues', teamId, name) as unknown as string
    return { ...workload, spec: { ...workload.spec, values: helmValues || '' } }
  }

  async create(editor: string, teamId: string, request: AplWorkloadRequest): Promise<AplWorkloadResponse> {
    return this.values.commitAndPush(editor, async (worktree) => {
      const workload = withoutValues(this.newResource(teamId, request))
      await worktree.write(workload)
      await this.writeValues(worktree, teamId, workload.metadata.name, request.spec.values || '{}')
      await worktree.createEmptyFile(getTeamWorkloadValuesManagedFilePath(teamId, workload.metadata.name))
      return workload as AplWorkloadResponse
    })
  }

  async replace(
    editor: string,
    teamId: string,
    name: string,
    request: AplWorkloadRequest,
  ): Promise<AplWorkloadResponse> {
    return this.values.commitAndPush(editor, (worktree) =>
      this.writeChange(worktree, this.replacedResource(teamId, name, request), request),
    )
  }

  async patch(
    editor: string,
    teamId: string,
    name: string,
    request: DeepPartial<AplWorkloadRequest>,
  ): Promise<AplWorkloadResponse> {
    return this.values.commitAndPush(editor, (worktree) =>
      this.writeChange(worktree, this.patchedResource(teamId, name, request), request),
    )
  }

  async delete(editor: string, teamId: string, name: string): Promise<void> {
    await this.values.commitAndPush(editor, async (worktree) => {
      await worktree.delete('AplTeamWorkload', teamId, name)
      await worktree.deleteFile(getTeamWorkloadValuesFilePath(teamId, name))
      await worktree.deleteFile(getTeamWorkloadValuesManagedFilePath(teamId, name))
    })
  }

  /** The values file is only written when the request has values; leaving them out keeps the current ones. */
  private async writeChange(
    worktree: WorktreeWriter,
    changed: AplTeamObject,
    request: DeepPartial<AplWorkloadRequest>,
  ): Promise<AplWorkloadResponse> {
    const workload = withoutValues(changed)
    await worktree.write(workload)
    const teamId = workload.metadata.labels['apl.io/teamId']
    if (request.spec && 'values' in request.spec)
      await this.writeValues(worktree, teamId, workload.metadata.name, request.spec.values!)
    return workload as AplWorkloadResponse
  }

  private async writeValues(worktree: WorktreeWriter, teamId: string, name: string, helmValues: string) {
    await worktree.writeText(getTeamWorkloadValuesFilePath(teamId, name), helmValues)
  }
}
