import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// Runs the Vercel function in api/claude.js on the dev server, since it
// executes SDK code rather than just forwarding like the proxies below.
function claudeDevApi(env) {
  return {
    name: 'claude-dev-api',
    configureServer(server) {
      for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_WORKSPACE_ID', 'CLAUDE_MODEL']) {
        if (env[key] && !process.env[key]) process.env[key] = env[key]
      }
      server.middlewares.use('/api/claude', async (req, res) => {
        res.status = (code) => { res.statusCode = code; return res }
        res.json = (body) => {
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify(body))
        }
        try {
          const chunks = []
          for await (const chunk of req) chunks.push(chunk)
          const raw = Buffer.concat(chunks).toString()
          try {
            req.body = raw ? JSON.parse(raw) : {}
          } catch {
            return res.status(400).json({ error: 'Invalid JSON body' })
          }
          const { default: handler } = await server.ssrLoadModule('/api/claude.js')
          await handler(req, res)
        } catch (err) {
          res.status(500).json({ error: err.message })
        }
      })
    },
  }
}

// Saves the debug view's files into the next numbered folder, e.g.
// ~/Documents/Comicpath/debug 004. Dev only: it writes to this machine.
const DEBUG_DIR = path.join(os.homedir(), 'Documents', 'Comicpath')

function debugSaveDevApi() {
  return {
    name: 'debug-save-dev-api',
    configureServer(server) {
      server.middlewares.use('/api/debug-save', async (req, res) => {
        const reply = (code, body) => {
          res.statusCode = code
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify(body))
        }
        if (req.method !== 'POST') return reply(405, { error: 'POST only' })
        try {
          const chunks = []
          for await (const chunk of req) chunks.push(chunk)
          const { files } = JSON.parse(Buffer.concat(chunks).toString())
          await fs.mkdir(DEBUG_DIR, { recursive: true })
          const last = (await fs.readdir(DEBUG_DIR))
            .map((name) => Number(/^debug (\d+)$/.exec(name)?.[1]) || 0)
            .reduce((a, b) => Math.max(a, b), 0)
          const folder = `debug ${String(last + 1).padStart(3, '0')}`
          const dir = path.join(DEBUG_DIR, folder)
          await fs.mkdir(dir)
          for (const f of files) {
            await fs.writeFile(path.join(dir, path.basename(f.name)), Buffer.from(f.data, 'base64'))
          }
          reply(200, { folder, path: dir })
        } catch (err) {
          reply(500, { error: err.message })
        }
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [react(), claudeDevApi(env), debugSaveDevApi()],
    server: {
      proxy: {
        '/api/groq': {
          target: 'https://api.groq.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/groq/, ''),
          headers: {
            'Authorization': `Bearer ${env.GROQ_API_KEY}`,
          },
        },
        '/api/metron': {
          target: 'https://metron.cloud/api',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/metron/, ''),
          headers: {
            'Authorization': `Bearer ${env.METRON_API_TOKEN || ''}`,
            'User-Agent': 'ComicPath/1.0',
          },
        },
        '/api/openlibrary': {
          target: 'https://openlibrary.org',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/openlibrary/, ''),
          headers: { 'User-Agent': 'ComicPath/1.0' },
        },
        '/api/googlebooks': {
          target: 'https://www.googleapis.com/books/v1',
          changeOrigin: true,
          rewrite: (path) => {
            const rewritten = path.replace(/^\/api\/googlebooks/, '');
            if (!env.GOOGLE_BOOKS_API_KEY) return rewritten;
            const sep = rewritten.includes('?') ? '&' : '?';
            return `${rewritten}${sep}key=${env.GOOGLE_BOOKS_API_KEY}`;
          },
        },
        '/api/comicvine': {
          target: 'https://comicvine.gamespot.com/api',
          changeOrigin: true,
          rewrite: (path) => {
            const rewritten = path.replace(/^\/api\/comicvine/, '');
            const sep = rewritten.includes('?') ? '&' : '?';
            return `${rewritten}${sep}api_key=${env.COMICVINE_API_KEY}&format=json`;
          },
        },
      },
    },
  }
})
