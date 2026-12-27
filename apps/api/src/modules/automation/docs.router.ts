import { Router } from 'express'
import { openapi } from './openapi'

// /api/v1/docs used to be a page of its own. The guide now lives in the documentation website (see modules/docs), so this address forwards there.
// The machine-readable OpenAPI file stays here for Postman, Swagger and code generators: /api/v1/docs/openapi.json.
export const docsRouter = Router()
export const API_REFERENCE_PATH = '/docs/integration/api-reference/'

docsRouter.get('/openapi.json', (_req, res) => { res.setHeader('Cache-Control', 'public, max-age=300'); res.json(openapi) })
docsRouter.get('/', (_req, res) => res.redirect(301, API_REFERENCE_PATH))

if (require.main === module) {
  console.assert(API_REFERENCE_PATH.startsWith('/docs/') && API_REFERENCE_PATH.endsWith('/'), 'forwards into the docs site')
  console.log('docs forward ok')
}
