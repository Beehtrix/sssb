import { appMode } from '@sssb/kit/adapters/index'

/**
 * Liveness: the server is up, its adapters loaded (importing the registry builds them, and real mode refuses an
 * environment that lacks what a deployment needs), and in which mode it runs. It reads no data, so it needs no
 * `authorize(...)`. `sssb check-server` asks it of the packaged server, and a deploy asks it of the deployed one.
 */
export function GET() {
    return Response.json({ ok: true, mode: appMode })
}
