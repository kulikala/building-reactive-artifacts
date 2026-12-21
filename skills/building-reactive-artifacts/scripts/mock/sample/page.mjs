// Serves page.html with the document in the mock's database embedded in its page data, so that a reload after
// a pasted request shows what the agent would publish. The reset config's pageData overrides the page's
// waiting times, so that timeouts can be tried in seconds.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PAGE = join(dirname(fileURLToPath(import.meta.url)), 'page.html')
const DATA = /(<script type="application\/json" id="page-data">)([\s\S]*?)(<\/script>)/

export default async function page ({ docs, mock }) {
  const html = readFileSync(PAGE, 'utf8')
  const start = JSON.parse(html.match(DATA)[2])
  const doc = docs.find(d => d.path === 'doc/main')?.data || start.doc
  const data = JSON.stringify({ ...start, ...(mock.config.pageData || {}), doc }).replace(/</g, '\\u003c')
  return html.replace(DATA, (_, a, _b, c) => a + data + c)
}
