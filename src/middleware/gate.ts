import { RequestHandler } from 'express'
import { ApiLockedError, ApiNotReadyError } from 'src/error'
import { OpenApiRequestExt } from 'src/otomi-models'
import { resources } from 'src/resources'

/** Rejects requests until Root has its values, and writes while a git migration locks the API. */
export function gateMiddleware(): RequestHandler {
  return function nextHandler(req: OpenApiRequestExt, res, next): any {
    // Engine.IO owns /ws/
    if (req.path === '/ws' || req.path.startsWith('/ws/')) return res.sendStatus(404)
    const { loaded, locked } = resources(req).session.apiStatus()
    if (!loaded) throw new ApiNotReadyError()
    // Logout and password reset only touch Dex, so they keep working during a git migration.
    if (req.path === '/v2/user/logout' || req.path === '/v2/user/reset-password') return next()
    if (locked && ['patch', 'post', 'put', 'delete'].includes(req.method.toLowerCase())) throw new ApiLockedError()
    return next()
  }
}
