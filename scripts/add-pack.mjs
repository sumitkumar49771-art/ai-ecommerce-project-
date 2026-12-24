// Adds  "pack": "node scripts/pack.mjs"  to package.json. Other settings are kept.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const file = fileURLToPath(new URL('../package.json', import.meta.url))
const had = existsSync(file)
const pkg = had ? JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : { private: true }
pkg.scripts = { ...pkg.scripts, pack: 'node scripts/pack.mjs' }
writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n')
console.log(had ? 'package.json me "pack" jod diya.' : 'Naya package.json bana diya.')
console.log('Ab chalaiye: npm run pack')
