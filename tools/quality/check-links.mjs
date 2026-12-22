import { existsSync, globSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import GithubSlugger from 'github-slugger'
import MarkdownIt from 'markdown-it'
import parseConfig from 'markdownlint-cli2/parsers/jsonc'

const root = resolve(import.meta.dirname, '../..')
const config = parseConfig(readFileSync(resolve(root, '.markdownlint-cli2.jsonc'), 'utf8'))
const markdown = new MarkdownIt()
const headings = new Map()
const links = []
const skills = new Set()

// Match the Markdown lint scope, including untracked files in a local checkout.
for (const path of globSync(config.globs, { cwd: root, exclude: config.ignores })) {
  const file = path.split(sep).join('/')
  const tokens = markdown.parse(readFileSync(resolve(root, file), 'utf8'), {})
  const ids = new Set()
  const slugger = new GithubSlugger()
  headings.set(file, ids)
  for (const [i, token] of tokens.entries()) {
    if (token.type !== 'inline') continue
    if (tokens[i - 1]?.type === 'heading_open') {
      const title = token.children.map(child => child.content).join('')
      ids.add(slugger.slug(title))
    }
    for (const child of token.children) {
      if (file === 'AGENTS.md' && child.type === 'code_inline' && /^\$[a-z][\w-]*$/.test(child.content)) {
        skills.add(child.content.slice(1))
      }
      const url = child.attrGet('href') ?? child.attrGet('src')
      if (url && !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(url)) {
        links.push({ file, line: (token.map?.[0] ?? 0) + 1, url })
      }
    }
  }
}

function problem(file, url) {
  const [location, fragment] = url.split('#', 2)
  const path = decodeURIComponent(location.split('?')[0]).replaceAll('\\', '/')
  const source = resolve(root, file)
  const target = path ? resolve(dirname(source), path) : source
  const local = relative(root, target).split(sep).join('/')
  if (isAbsolute(local) || local === '..' || local.startsWith('../')) return '链接超出仓库'
  const engineering = file === 'HANDOFF.md' || /^(docs|openspec)\//.test(file)
  if (engineering && /^learning(?:\/|$)/i.test(local)) {
    return '工程交接、文档与规格不能依赖工程案例目录'
  }
  if (!existsSync(target)) return '目标不存在'
  if (fragment && headings.has(local) && !headings.get(local).has(decodeURIComponent(fragment))) {
    return '找不到标题锚点'
  }
}

let errors = 0
for (const name of skills) {
  const path = resolve(root, '.agents/skills', name, 'SKILL.md')
  const source = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source)?.[1]
  const declared = /^name:[ \t]*["']?([\w-]+)["']?\s*$/m.exec(header)?.[1]
  if (declared !== name) {
    console.error(`AGENTS.md: $${name} 缺少对应的 SKILL.md 或声明名称不符`)
    errors++
  }
}
for (const { file, line, url } of links) {
  try {
    const issue = problem(file, url)
    if (issue) throw new Error(issue)
  } catch (error) {
    console.error(`${file}:${line} ${error.message}  ${url}`)
    errors++
  }
}
console.log(`检查 ${headings.size} 份 Markdown、${links.length} 个本地链接、${skills.size} 个 Skill 入口，发现 ${errors} 个问题`)
if (errors || !headings.size || !links.length || !skills.size) process.exitCode = 1
