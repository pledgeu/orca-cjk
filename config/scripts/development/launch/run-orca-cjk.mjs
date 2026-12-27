import path from 'node:path'
import { getAppDataDir } from '../instance-isolation/dev-instance-isolation.mjs'

const env = process.env
const profile = path.resolve(
  env.ORCA_CJK_USER_DATA_PATH || path.join(getAppDataDir(), 'orca-dev-cjk')
)

// A launch from an Orca terminal must not reuse its profile, renderer or debug endpoint.
if (env.ORCA_DEV_REPO_ROOT) {
  delete env.ORCA_DEV_RENDERER_PORT
  delete env.REMOTE_DEBUGGING_PORT
  delete env.ORCA_DEV_STABLE_NAME
}
delete env.ORCA_DEV_REPO_ROOT
delete env.ORCA_DEV_PROFILE
delete env.ORCA_DEV_SEED_PROFILE
delete env.ORCA_USER_DATA_PATH
env.ORCA_CJK_DEV = '1'
env.RENDERER_VITE_CJK_DESKTOP = '1'
const { DEV_BUNDLE_DISPLAY_NAME } =
  await import('../electron-bundle-cache/dev-electron-bundle-identity.mjs')
env.ORCA_DEV_USER_DATA_PATH = profile
env.ORCA_DEV_INSTANCE_KEY = profile
env.ORCA_DEV_INSTANCE_LABEL = DEV_BUNDLE_DISPLAY_NAME
env.ORCA_DEV_DOCK_TITLE = DEV_BUNDLE_DISPLAY_NAME
env.ORCA_TELEMETRY_DISABLED = '1'
env.ORCA_PLUGIN_AUTO_UPDATE = '0'

await import('./run-electron-vite-dev.mjs')
