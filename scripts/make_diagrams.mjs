import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Usage: node scripts/make_diagrams.mjs [output-directory]
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = resolve(process.argv[2] ?? resolve(ROOT, 'docs', 'diagrams'))
mkdirSync(OUT, { recursive: true })

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const FONT = "Microsoft YaHei, PingFang SC, Segoe UI, sans-serif"

const C = {
  dsh:    { fill: '#fefce8', stroke: '#ca8a04' },
  spine:  { fill: '#f8fafc', stroke: '#334155' },
  tf:     { fill: '#ecfdf5', stroke: '#059669' },
  bili:   { fill: '#eff6ff', stroke: '#2563eb' },
  guard:  { fill: '#fef2f2', stroke: '#dc2626' },
  note:   { fill: '#ffffff', stroke: '#94a3b8' },
}

function box(o) {
  const { x, y, w, h } = o
  const c = C[o.kind || 'spine']
  const dash = o.dash ? ` stroke-dasharray="6 4"` : ''
  const lines = o.lines || []
  const lh = o.lh || 22
  const fs = o.fs || 15
  const weight = o.bold ? ' font-weight="600"' : ''
  const startY = y + h / 2 - ((lines.length - 1) * lh) / 2 + fs * 0.36
  const spans = lines.map((line, i) => {
    const fill = (o.muted && o.muted.includes(i)) ? '#64748b' : '#0f172a'
    return `<text x="${x + w / 2}" y="${startY + i * lh}" font-family="${FONT}" font-size="${fs}"${weight} fill="${fill}" text-anchor="middle">${esc(line)}</text>`
  }).join('')
  return `<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${o.rx ?? 10}" fill="${c.fill}" stroke="${c.stroke}" stroke-width="${o.sw || 1.8}"${dash}/>${spans}</g>`
}

function arrow(x1, y1, x2, y2, o = {}) {
  const dash = o.dash ? ` stroke-dasharray="6 4"` : ''
  const color = o.color || '#475569'
  const marker = o.dash ? 'url(#ah)' : 'url(#a)'
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${o.sw || 1.8}"${dash} marker-end="${marker}"/>`
}

function label(x, y, text, o = {}) {
  return `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${o.fs || 13}" fill="${o.color || '#475569'}" text-anchor="${o.anchor || 'middle'}"${o.bold ? ' font-weight="600"' : ''}>${esc(text)}</text>`
}

const DEFS = `<defs>
<marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#475569"/></marker>
<marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#94a3b8"/></marker>
</defs>`

const wrap = (w, h, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<rect width="${w}" height="${h}" fill="#ffffff"/>
${DEFS}
${body}
</svg>`

// ───────────────────────── Diagram A: request path ─────────────────────────
{
  const W = 1280, H = 1500
  const SX = 480, SW = 420, CX = SX + SW / 2   // spine
  const b = []

  b.push(`<text x="40" y="30" font-family="${FONT}" font-size="20" font-weight="700" fill="#0f172a">TurnFold v2 — 请求路径与两个折叠位点</text>`)

  b.push(box({ x: SX, y: 60, w: SW, h: 64, kind: 'spine', lines: ['用户输入 / 继续轮次'] }))
  b.push(box({ x: SX, y: 160, w: SW, h: 64, kind: 'dsh', lines: ['DSH Agent Loop · turn()'] }))
  b.push(box({ x: SX, y: 260, w: SW, h: 76, kind: 'dsh', lines: ['pre-step：组装请求', 'messages + tools + system'] }))

  // internal compressor, side
  b.push(box({
    x: 40, y: 250, w: 380, h: 150, kind: 'dsh',
    lines: ['内置压缩器 compaction-basic', '（仅当 ctx.compaction 存在）', '按 token 压力摘要', '→ 写 checkpoint 到会话面'],
    fs: 14, lh: 24,
  }))
  b.push(arrow(420, 300, 480, 300, { dash: true }))
  b.push(arrow(480, 340, 420, 340, { dash: true }))
  b.push(label(450, 288, '触发', { fs: 12, color: '#94a3b8' }))
  b.push(label(450, 362, '写回', { fs: 12, color: '#94a3b8' }))
  b.push(box({ x: 40, y: 420, w: 380, h: 52, kind: 'note', lines: ['持久：改写会话面，原文被摘要遮蔽'], fs: 13 }))

  b.push(box({ x: SX, y: 440, w: SW, h: 64, kind: 'spine', lines: ['llm/stream 瀑布（请求已 deep-frozen）'] }))
  b.push(box({ x: SX, y: 560, w: SW, h: 92, kind: 'tf', bold: true, lines: ['TurnFold · stream 阶段', '折叠 messages[] → 每请求临时生效'] }))
  b.push(box({ x: SX, y: 700, w: SW, h: 64, kind: 'spine', lines: ['provider adapter → HTTP'] }))
  b.push(box({ x: SX, y: 800, w: SW, h: 76, kind: 'bili', lines: ['bili 代理（外部压缩器，若启用）', '入站 body 保持原样'] }))
  b.push(box({ x: SX, y: 912, w: SW, h: 76, kind: 'bili', lines: ['会话处理：折叠块 / shed / compress-loop', '依赖原始 message id 与内容哈希'] }))
  b.push(box({ x: SX, y: 1024, w: SW, h: 64, kind: 'bili', lines: ['egressTransforms（所有处理之后）'] }))
  b.push(box({ x: SX, y: 1124, w: SW, h: 92, kind: 'tf', bold: true, lines: ['TurnFold · egress 阶段', '折叠 body.input[] → 每请求临时生效'] }))
  b.push(box({ x: SX, y: 1260, w: SW, h: 64, kind: 'bili', lines: ['re-sign / v1Wrap / fetch'] }))
  b.push(box({ x: SX, y: 1360, w: SW, h: 64, kind: 'spine', lines: ['上游模型'] }))

  const chain = [
    [124, 160], [224, 260], [336, 440], [504, 560], [652, 700], [764, 800], [876, 912], [988, 1024], [1088, 1124], [1216, 1260], [1324, 1360],
  ]
  for (const [y1, y2] of chain) b.push(arrow(CX, y1, CX, y2))

  // right annotations
  b.push(box({ x: 940, y: 560, w: 310, h: 92, kind: 'tf', lines: ['启用条件：placement = stream', '无外部压缩器时'], fs: 13 }))
  b.push(arrow(900, 606, 940, 606, { dash: true }))
  b.push(box({ x: 940, y: 1124, w: 310, h: 92, kind: 'tf', lines: ['启用条件：placement = egress', 'bili 活跃时唯一正确位点'], fs: 13 }))
  b.push(arrow(900, 1170, 940, 1170, { dash: true }))
  b.push(box({ x: 940, y: 828, w: 310, h: 76, kind: 'guard', lines: ['两个阶段互斥', 'placement 只选其一，绝不叠加'], fs: 13 }))

  b.push(label(40, 1462, 'TurnFold 折叠是每请求的临时变换：不写会话日志、不产生 checkpoint、原文完整保留、对上游可重放。', { fs: 14, anchor: 'start', color: '#334155' }))

  writeFileSync(`${OUT}/flow-request.svg`, wrap(W, H, b.join('\n')), 'utf8')
}

// ───────────────────────── Diagram B: fold algorithm ─────────────────────────
{
  const W = 1240, H = 1140
  const SX = 330, SW = 460, CX = SX + SW / 2
  const b = []

  b.push(`<text x="40" y="30" font-family="${FONT}" font-size="20" font-weight="700" fill="#0f172a">TurnFold v2 — 折叠算法与守卫</text>`)

  b.push(box({ x: SX, y: 60, w: SW, h: 64, kind: 'spine', lines: ['输入 items[]（responses / anthropic / core Message）'] }))
  b.push(box({ x: SX, y: 160, w: SW, h: 64, kind: 'spine', lines: ['units(items)：模型轮次成本', 'assistant 记 1，工具调用对记 1，其余 0'] }))
  b.push(box({ x: SX, y: 260, w: SW, h: 76, kind: 'spine', lines: ['chains(items)：call ↔ output 配对', '不配对的链整条跳过，绝不拆开'] }))
  b.push(box({
    x: SX, y: 372, w: SW, h: 104, kind: 'spine',
    lines: ['候选过滤', '排除 system / developer / 首条 user / 最新 user', 'reasoning / encrypted_content / item_reference', 'compaction / 图片与附件'],
    fs: 13, lh: 22,
  }))
  b.push(box({ x: SX, y: 512, w: SW, h: 76, kind: 'spine', lines: ['选前缀边界', '从尾部累计 units ≥ keepRecentUnits'] }))
  b.push(box({ x: SX, y: 624, w: SW, h: 76, kind: 'dsh', bold: true, lines: ['判定：afterChars ≤ beforeChars × (1 + overhead) ?'] }))
  b.push(box({ x: SX, y: 736, w: SW, h: 90, kind: 'tf', lines: ['生成归档片段', 'header + sha256(原文) id + 分片序号 + 原文'] }))
  b.push(box({ x: SX, y: 862, w: SW, h: 76, kind: 'tf', lines: ['返回 { items, beforeUnits, afterUnits, stats }'] }))
  b.push(box({ x: SX, y: 974, w: SW, h: 64, kind: 'note', lines: ['幂等：片段自带 header → 再次进入直接跳过'] }))

  for (const [y1, y2] of [[124, 160], [224, 260], [336, 372], [476, 512], [588, 624], [700, 736], [826, 862], [938, 974]]) {
    b.push(arrow(CX, y1, CX, y2))
  }

  // reject branch
  b.push(box({ x: 830, y: 624, w: 370, h: 76, kind: 'guard', lines: ['否 → 放弃折叠', '返回 undefined（fail-open，原样转发）'], fs: 13 }))
  b.push(arrow(790, 662, 830, 662, { dash: true, color: '#dc2626' }))

  // guard list
  b.push(box({
    x: 830, y: 160, w: 370, h: 330, kind: 'note',
    lines: ['守卫清单（缺一即回滚）', '', '① 配对守卫  call/output 不可拆', '② 协议守卫  reasoning 不可转文本', '③ 字节守卫  膨胀超限即放弃', '④ 幂等守卫  归档不套归档', '⑤ 辅助守卫  purpose=compaction 跳过', '⑥ 位置守卫  bili 活跃时不走 stream'],
    fs: 13, lh: 26,
  }))

  b.push(label(40, 1090, '除重试深度外，全部步骤都是纯函数：同一 items[] 必得同一结果，保证上游前缀缓存与重放稳定。', { fs: 14, anchor: 'start', color: '#334155' }))

  writeFileSync(`${OUT}/flow-fold.svg`, wrap(W, H, b.join('\n')), 'utf8')
}

console.log('written')
