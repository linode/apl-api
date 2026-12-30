import { ForbiddenError, HttpError } from 'src/error'
import { AplBuildRequest } from 'src/otomi-models'
import { assertMinLength } from './assert'
import { TeamResourceRules } from './team-resources'

const MAX_IMAGE_NAME_LENGTH = 128

export const buildRules = (isAppEnabled: (name: string) => boolean): TeamResourceRules<AplBuildRequest> => ({
  checkNew(build) {
    if (!isAppEnabled('tekton') || !isAppEnabled('harbor'))
      throw new ForbiddenError('Tekton and Harbor need to be enabled, cannot create container image')
    assertMinLength('Secret name', build.spec.secretName, 2)
    if (`${build.spec.imageName}-${build.spec.tag}`.length > MAX_IMAGE_NAME_LENGTH)
      throw new HttpError(
        400,
        `Invalid container image name, the combined image name and tag must not exceed ${MAX_IMAGE_NAME_LENGTH} characters.`,
      )
  },
})
