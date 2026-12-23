import { AlreadyExists, ValidationError } from 'src/error'
import { AplCodeRepoRequest, AplCodeRepoResponse, DeepPartial } from 'src/otomi-models'
import { normalizeRepoUrl } from 'src/utils/codeRepoUtils'
import { ValuesRepository } from 'src/values/values-repository'
import { TeamResourceRules, TeamResources } from './team-resources'

type CodeRepoSpec = AplCodeRepoRequest['spec']

/** External URLs are normalized, so the same repository can't be added twice in another notation. */
function normalizedUrl({ gitService, repositoryUrl, private: isPrivate }: CodeRepoSpec): string | null {
  if (gitService === 'gitea') return repositoryUrl.trim().replace(/\/$/, '')
  return normalizeRepoUrl(repositoryUrl, isPrivate ?? false, false)
}

function withoutUnusedFields<Spec extends DeepPartial<CodeRepoSpec>>(spec: Spec = {} as Spec): Spec {
  const cleaned = { ...spec }
  if (!cleaned.private) delete cleaned.secret
  if (cleaned.gitService === 'gitea') delete cleaned.private
  return cleaned
}

export const codeRepoRules = (
  teamRepos: (teamId: string) => AplCodeRepoResponse[],
): TeamResourceRules<AplCodeRepoRequest> => ({
  checkNew(repo, teamId) {
    const url = normalizedUrl(repo.spec)
    if (teamRepos(teamId).some((existing) => normalizedUrl(existing.spec) === url))
      throw new AlreadyExists('Code repository URL already exists')
  },
})

/** Code repos are stored with a normalized URL and without fields their git service doesn't use. */
export class CodeRepos extends TeamResources<AplCodeRepoRequest, AplCodeRepoResponse> {
  constructor(values: ValuesRepository) {
    super(
      values,
      'AplTeamCodeRepo',
      'Code repo',
      codeRepoRules((teamId) => values.getTeamResources('AplTeamCodeRepo', teamId) as AplCodeRepoResponse[]),
    )
  }

  async create(editor: string, teamId: string, repo: AplCodeRepoRequest): Promise<AplCodeRepoResponse> {
    const repositoryUrl = normalizedUrl(repo.spec)
    if (!repositoryUrl) throw new ValidationError('Invalid repository URL')
    return super.create(editor, teamId, { ...repo, spec: withoutUnusedFields({ ...repo.spec, repositoryUrl }) })
  }

  async replace(editor: string, teamId: string, name: string, repo: AplCodeRepoRequest): Promise<AplCodeRepoResponse> {
    return super.replace(editor, teamId, name, { ...repo, spec: withoutUnusedFields(repo.spec) })
  }

  async patch(
    editor: string,
    teamId: string,
    name: string,
    repo: DeepPartial<AplCodeRepoRequest>,
  ): Promise<AplCodeRepoResponse> {
    return super.patch(editor, teamId, name, { ...repo, spec: withoutUnusedFields(repo.spec) })
  }
}
