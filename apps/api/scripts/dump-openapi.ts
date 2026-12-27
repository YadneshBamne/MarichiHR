// Writes the integration API's OpenAPI file into the documentation site (docs-site/public/downloads), which the API reference page is built from.
//   npm run openapi        (from apps/api)
import fs from 'fs'
import path from 'path'
import { openapi } from '../src/modules/automation/openapi'
fs.writeFileSync(path.join(__dirname, '../docs-site/public/downloads/marichihr-integration-openapi.json'), JSON.stringify(openapi, null, 2))
console.log('OpenAPI file written')
