// Rebuilds src/assets/iconify-icons/generated-icons.css with ONLY the tabler icons used in src/.
// Source: the full icon bundle of the Vuexy template (pass its path, or keep the default).
//   node scripts/build-icons.mjs [path/to/full/generated-icons.css]
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'src/assets/iconify-icons/generated-icons.css')
const source = process.argv[2] || join(root, '../tmp-guidance-teacher-system/src/assets/iconify-icons/generated-icons.css')

const walk = dir => readdirSync(dir).flatMap(f => {
  const p = join(dir, f)
  return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|css)$/.test(f) && p !== out ? [p] : []
})
const used = new Set()
for (const file of walk(join(root, 'src'))) {
  for (const m of readFileSync(file, 'utf8').matchAll(/tabler-[a-z0-9]+(?:-[a-z0-9]+)*/g)) used.add(m[0])
}

const css = readFileSync(source, 'utf8')
const rules = new Map()
for (const m of css.matchAll(/^\.(tabler-[a-z0-9-]+) \{\n(  --svg: [^\n]+)\n\}/gm)) rules.set(m[1], m[2])

const names = [...used].filter(n => rules.has(n)).sort()
const missing = [...used].filter(n => !rules.has(n) && n !== 'tabler-')
const base = `${names.map(n => '.' + n).join(', ')} {
  display: inline-block;
  width: 1em;
  height: 1em;
  background-color: currentColor;
  -webkit-mask-image: var(--svg);
  mask-image: var(--svg);
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-size: 100% 100%;
  mask-size: 100% 100%;
}
`
writeFileSync(out, base + names.map(n => `\n.${n} {\n${rules.get(n)}\n}\n`).join(''))
console.log(`icons: ${names.length} written` + (missing.length ? ` | NOT FOUND: ${missing.join(', ')}` : ''))
