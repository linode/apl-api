import Debug from 'debug'
import { ForbiddenError, OtomiError } from 'src/error'
import { checkPodExists, getCloudttyActiveTime, watchPodUntilRunning } from 'src/k8s-operations'
import { Cloudtty, SessionUser } from 'src/otomi-models'
import CloudTty, { ttyId } from 'src/tty'
import { cleanEnv, TTY_IMAGE_REPOSITORY, TTY_IMAGE_TAG } from 'src/validators'
import { ValuesRepository } from 'src/values/values-repository'

const debug = Debug('otomi:resources:cloudshells')
const env = cleanEnv({ TTY_IMAGE_REPOSITORY, TTY_IMAGE_TAG })

/** A browser shell per user, in their team's namespace or in team-admin for platform admins. */
export class CloudShells {
  private tty?: CloudTty

  constructor(private values: ValuesRepository) {}

  /** Opens the user's shell, or reuses the one that runs. */
  async connect(teamId: string, sessionUser: SessionUser): Promise<Cloudtty> {
    const domainSuffix = this.values.getSetting('cluster')?.domainSuffix
    const isAdmin = sessionUser.isPlatformAdmin
    if (!isAdmin && !sessionUser.teams.includes(teamId)) {
      throw new ForbiddenError('Cannot open a cloud shell in a team you are not a member of.')
    }
    const targetNamespace = isAdmin ? 'team-admin' : `team-${teamId}`
    if (!sessionUser.sub) {
      debug('No user sub found, cannot connect to shell.')
      throw new OtomiError(500, 'No user sub found, cannot connect to shell.')
    }
    if (!domainSuffix) {
      debug('No cluster domain suffix found, cannot connect to shell.')
      throw new OtomiError(500, 'No cluster domain suffix found, cannot connect to shell.')
    }
    const id = ttyId(sessionUser.sub)
    const ttyName = `tty-${id}`
    const iFrameUrl = `https://tty.${domainSuffix}/${id}`
    if (await checkPodExists(targetNamespace, ttyName)) return { iFrameUrl }

    await this.client().createTty(teamId, sessionUser, domainSuffix)
    await watchPodUntilRunning(targetNamespace, ttyName)

    // check the pod every 30 minutes and terminate it after 2 hours of inactivity
    const ISACTIVE_INTERVAL = 30 * 60 * 1000
    const TERMINATE_TIMEOUT = 2 * 60 * 60 * 1000
    const intervalId = setInterval(() => {
      getCloudttyActiveTime(targetNamespace, ttyName)
        .then(async (activeTime: number) => {
          if (activeTime > TERMINATE_TIMEOUT) {
            await this.client().deleteTty(teamId, sessionUser)
            clearInterval(intervalId)
            debug(`Cloudtty terminated after ${TERMINATE_TIMEOUT / (60 * 60 * 1000)} hours of inactivity`)
          }
        })
        .catch((e) => debug(`Checking cloudtty activity failed: ${e.message}`))
    }, ISACTIVE_INTERVAL)

    return { iFrameUrl }
  }

  async delete(teamId: string, sessionUser: SessionUser): Promise<void> {
    if (!sessionUser.isPlatformAdmin && !sessionUser.teams.includes(teamId)) {
      throw new ForbiddenError('Cannot delete a cloud shell in a team you are not a member of.')
    }
    await this.client().deleteTty(teamId, sessionUser)
  }

  private client(): CloudTty {
    this.tty ??= new CloudTty({ imageRepository: env.TTY_IMAGE_REPOSITORY, imageTag: env.TTY_IMAGE_TAG })
    return this.tty
  }
}
