import { isEmpty, omit } from 'lodash'
import { getAppSchema } from 'src/app'
import { BadRequestError, NotExistError } from 'src/error'
import { AplObject, App, buildPlatformObject } from 'src/otomi-models'
import { ValuesRepository } from 'src/values/values-repository'

const kind = 'AplApp'

const canToggle = (id: string): boolean => getAppSchema(id).properties!.enabled !== undefined

/** Platform apps. Each app's values are stored in its own file; `_rawValues` overrides chart values. */
export class Apps {
  constructor(private values: ValuesRepository) {}

  async edit(editor: string, id: string, data: App): Promise<App> {
    const spec: Record<string, any> = omit(data.values, ['enabled', '_rawValues'])
    if (!isEmpty(data.values?._rawValues)) spec._rawValues = data.values!._rawValues
    if (canToggle(id)) spec.enabled = !!data.values?.enabled

    await this.values.commitAndPush(editor, async (worktree) => {
      this.stored(id)
      await worktree.write(buildPlatformObject(kind, id, spec))
    })
    return { id, values: spec }
  }

  async toggle(editor: string, ids: string[], enabled: boolean): Promise<void> {
    await this.values.commitAndPush(editor, async (worktree) => {
      const toggled = ids.map((id) => this.stored(id)).filter((app) => canToggle(app.metadata.name))
      if (toggled.length === 0) throw new BadRequestError(`Failed toggling apps ${ids.toString()}`)
      for (const app of toggled) {
        await worktree.write(buildPlatformObject(kind, app.metadata.name, { ...app.spec, enabled }))
      }
    })
  }

  private stored(id: string): AplObject {
    const app = this.values.getPlatformResource(kind, id)
    if (!app) throw new NotExistError(`App ${id} not found`)
    return app
  }
}
