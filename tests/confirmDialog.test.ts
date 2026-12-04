// What the confirmation dialog renders before, during and after a save. Escape, repeated keys and real saves are
// checked in a browser by tests/browser/tabs.mjs.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { createServer, type ViteDevServer } from 'vite'

// Node cannot read JSX. Vite turns it into code here; it serves nothing and reads no config or env file. The page is a
// module of its own, so that it and the component get the same copy of React.
const PAGE = `
  import { createElement } from 'react'
  import { renderToStaticMarkup } from 'react-dom/server'
  import { ConfirmDialog } from '/src/components/ui/ConfirmDialog.tsx'
  export const render = (busy) => renderToStaticMarkup(createElement(ConfirmDialog, { title: 'Settle?', confirmLabel: 'Settle', busy, onConfirm() {}, onCancel() {} }))
`
let vite: ViteDevServer
let page: { render: (busy?: boolean) => string }
before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, envFile: false, logLevel: 'error', appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true }, esbuild: { jsx: 'automatic' },
    plugins: [{ name: 'page', resolveId: (id) => (id === 'virtual:page' ? id : null), load: (id) => (id === 'virtual:page' ? PAGE : null) }],
  })
  page = await vite.ssrLoadModule('virtual:page') as typeof page
})
after(() => vite.close())

const render = (busy?: boolean) => {
  const html = page.render(busy)
  const button = (label: string) => html.match(new RegExp(`<button[^>]*>${label}</button>`))![0]
  return { html, cancelDisabled: / disabled=""/.test(button('Cancel')), confirmDisabled: / disabled=""/.test(button('Settle')) }
}

test('before saving, and again after a failed save, the dialog can be cancelled', () => {
  for (const busy of [undefined, false]) {
    const { html, cancelDisabled, confirmDisabled } = render(busy)
    assert.deepEqual([cancelDisabled, confirmDisabled], [false, false])
    assert.match(html, /^<dialog[^>]* closedby="closerequest"/)
    assert.doesNotMatch(html, /aria-busy|Saving/)
  }
})

test('while saving, Cancel and Escape are off, and the dialog says that it is saving, not that anything was cancelled', () => {
  const { html, cancelDisabled, confirmDisabled } = render(true)
  assert.deepEqual([cancelDisabled, confirmDisabled], [true, true])
  assert.match(html, /^<dialog[^>]* aria-busy="true" closedby="none"/)
  assert.match(html, /role="status"[^>]*>Saving…</)
  assert.doesNotMatch(html, /cancelled/i)
})
