# -*- coding: utf-8 -*-
"""Render PNG diagrams with Pillow; supply a CJK font for Chinese labels.

Usage: python scripts/make_diagrams.py [--output DIRECTORY] [--font FONT_FILE]
The TURNFOLD_DIAGRAM_FONT environment variable may also select a font file.
"""
import argparse
import os
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parents[1] / 'docs' / 'diagrams'
FONT_PATH = os.environ.get('TURNFOLD_DIAGRAM_FONT')

# Font names let Pillow use the platform's font search; no machine paths are
# embedded in the source. An explicit font file takes priority.
FONT_CANDIDATES = [
    'NotoSansCJK-Regular.ttc',
    'NotoSansSC-Regular.ttf',
    'msyh.ttc',
    'PingFang.ttc',
    'DejaVuSans.ttf',
]
BOLD_FONT_CANDIDATES = ['NotoSansCJK-Bold.ttc', 'NotoSansSC-Bold.ttf', 'msyhbd.ttc', 'DejaVuSans-Bold.ttf']
_cache = {}


def font(size, bold=False):
    key = (size, bold)
    if key not in _cache:
        if FONT_PATH:
            _cache[key] = ImageFont.truetype(str(Path(FONT_PATH).expanduser()), size)
        else:
            for candidate in (BOLD_FONT_CANDIDATES + FONT_CANDIDATES if bold else FONT_CANDIDATES):
                try:
                    _cache[key] = ImageFont.truetype(candidate, size)
                    break
                except OSError:
                    continue
            else:
                _cache[key] = ImageFont.load_default()
    return _cache[key]


C = {
    'dsh':   {'fill': '#fefce8', 'stroke': '#ca8a04'},
    'spine': {'fill': '#f8fafc', 'stroke': '#334155'},
    'tf':    {'fill': '#ecfdf5', 'stroke': '#059669'},
    'bili':  {'fill': '#eff6ff', 'stroke': '#2563eb'},
    'guard': {'fill': '#fef2f2', 'stroke': '#dc2626'},
    'note':  {'fill': '#ffffff', 'stroke': '#94a3b8'},
}

INK = '#0f172a'
MUTED = '#64748b'
LINE = '#475569'


def text_center(d, cx, cy, lines, size=15, bold=False, color=INK, lh=None):
    lh = lh or int(size * 1.5)
    f = font(size, bold)
    total = lh * (len(lines) - 1)
    y = cy - total / 2
    for line in lines:
        d.text((cx, y), line, font=f, fill=color, anchor='mm')
        y += lh


def box(d, x, y, w, h, lines, kind='spine', size=15, bold=False, lh=None,
        dash=False, color=None, radius=10, sw=2):
    c = C[kind]
    if dash:
        _rounded_dashed(d, x, y, w, h, radius, color or c['stroke'], sw)
    else:
        d.rounded_rectangle([x, y, x + w, y + h], radius=radius,
                            fill=c['fill'], outline=c['stroke'], width=sw)
    text_center(d, x + w / 2, y + h / 2, lines, size=size, bold=bold, lh=lh)


def _rounded_dashed(d, x, y, w, h, r, color, sw):
    def seg(x1, y1, x2, y2):
        _dash_line(d, x1, y1, x2, y2, color, sw)
    seg(x + r, y, x + w - r, y)
    seg(x + r, y + h, x + w - r, y + h)
    seg(x, y + r, x, y + h - r)
    seg(x + w, y + r, x + w, y + h - r)
    d.arc([x, y, x + 2 * r, y + 2 * r], 180, 270, fill=color, width=sw)
    d.arc([x + w - 2 * r, y, x + w, y + 2 * r], 270, 360, fill=color, width=sw)
    d.arc([x, y + h - 2 * r, x + 2 * r, y + h], 90, 180, fill=color, width=sw)
    d.arc([x + w - 2 * r, y + h - 2 * r, x + w, y + h], 0, 90, fill=color, width=sw)


def _dash_line(d, x1, y1, x2, y2, color, sw, dash=8, gap=6):
    import math
    dx, dy = x2 - x1, y2 - y1
    dist = math.hypot(dx, dy)
    if dist == 0:
        return
    ux, uy = dx / dist, dy / dist
    pos = 0.0
    while pos < dist:
        end = min(pos + dash, dist)
        d.line([x1 + ux * pos, y1 + uy * pos, x1 + ux * end, y1 + uy * end],
               fill=color, width=sw)
        pos = end + gap


def arrow(d, x1, y1, x2, y2, dash=False, color=LINE, sw=2, head=9):
    if dash:
        _dash_line(d, x1, y1, x2, y2, color, sw)
    else:
        d.line([x1, y1, x2, y2], fill=color, width=sw)
    import math
    ang = math.atan2(y2 - y1, x2 - x1)
    p1 = (x2 - head * math.cos(ang - 0.42), y2 - head * math.sin(ang - 0.42))
    p2 = (x2 - head * math.cos(ang + 0.42), y2 - head * math.sin(ang + 0.42))
    d.polygon([(x2, y2), p1, p2], fill=color)


def title(d, x, y, text):
    d.text((x, y), text, font=font(26, True), fill=INK, anchor='lt')


def caption(d, x, y, text):
    d.text((x, y), text, font=font(16), fill='#334155', anchor='lt')


# ─────────────────── Diagram A: request path ───────────────────
def diagram_request():
    W, H = 1340, 1560
    img = Image.new('RGB', (W, H), 'white')
    d = ImageDraw.Draw(img)
    title(d, 40, 28, 'TurnFold v2 — 请求路径与两个折叠位点')

    SX, SW = 470, 430
    CX = SX + SW // 2

    box(d, SX, 90, SW, 66, ['用户输入 / 继续轮次'], 'spine', 17)
    box(d, SX, 196, SW, 66, ['DSH Agent Loop · turn()'], 'dsh', 17)
    box(d, SX, 302, SW, 80, ['pre-step：组装请求', 'messages + tools + system'], 'dsh', 16)

    box(d, 40, 292, 390, 156,
        ['内置压缩器 compaction-basic', '（仅当 ctx.compaction 存在）', '按 token 压力摘要', '→ 写 checkpoint 到会话面'],
        'dsh', 15, lh=30)
    arrow(d, 430, 340, 470, 340, dash=True, color='#94a3b8')
    arrow(d, 470, 390, 430, 390, dash=True, color='#94a3b8')
    d.text((450, 326), '触发', font=font(13), fill='#94a3b8', anchor='mm')
    d.text((450, 406), '写回', font=font(13), fill='#94a3b8', anchor='mm')
    box(d, 40, 470, 390, 56, ['持久：改写会话面，原文被摘要遮蔽'], 'note', 14)

    box(d, SX, 476, SW, 66, ['llm/stream 瀑布（请求已 deep-frozen）'], 'spine', 15)
    box(d, SX, 598, SW, 96, ['TurnFold · stream 阶段', '折叠 messages[] → 每请求临时生效'], 'tf', 17, bold=True)
    box(d, SX, 744, SW, 66, ['provider adapter → HTTP'], 'spine', 17)
    box(d, SX, 846, SW, 80, ['bili 代理（外部压缩器，若启用）', '入站 body 保持原样'], 'bili', 16)
    box(d, SX, 962, SW, 80, ['会话处理：折叠块 / shed / compress-loop', '依赖原始 message id 与内容哈希'], 'bili', 15)
    box(d, SX, 1078, SW, 66, ['egressTransforms（所有处理之后）'], 'bili', 16)
    box(d, SX, 1180, SW, 96, ['TurnFold · egress 阶段', '折叠 body.input[] → 每请求临时生效'], 'tf', 17, bold=True)
    box(d, SX, 1312, SW, 66, ['re-sign / v1Wrap / fetch'], 'bili', 16)
    box(d, SX, 1414, SW, 66, ['上游模型'], 'spine', 17)

    for y1, y2 in [(156, 196), (262, 302), (382, 476), (542, 598), (694, 744),
                   (810, 846), (926, 962), (1042, 1078), (1144, 1180), (1276, 1312), (1378, 1414)]:
        arrow(d, CX, y1, CX, y2)

    box(d, 960, 598, 330, 96, ['启用条件：placement = stream', '无外部压缩器时'], 'tf', 14, lh=26)
    arrow(d, 900, 646, 960, 646, dash=True, color='#94a3b8')
    box(d, 960, 1180, 330, 96, ['启用条件：placement = egress', 'bili 活跃时唯一正确位点'], 'tf', 14, lh=26)
    arrow(d, 900, 1228, 960, 1228, dash=True, color='#94a3b8')
    box(d, 960, 872, 330, 80, ['两个阶段互斥', 'placement 只选其一，绝不叠加'], 'guard', 15, lh=28)

    caption(d, 40, 1508, 'TurnFold 折叠是每请求的临时变换：不写会话日志、不产生 checkpoint、原文完整保留、对上游可重放。')
    img.save(os.path.join(OUT, 'flow-request.png'))
    return img.size


# ─────────────────── Diagram B: fold algorithm ───────────────────
def diagram_fold():
    W, H = 1320, 1180
    img = Image.new('RGB', (W, H), 'white')
    d = ImageDraw.Draw(img)
    title(d, 40, 28, 'TurnFold v2 — 折叠算法与守卫')

    SX, SW = 330, 470
    CX = SX + SW // 2

    box(d, SX, 92, SW, 66, ['输入 items[]（responses / anthropic / core）'], 'spine', 15)
    box(d, SX, 196, SW, 66, ['units(items)：模型轮次成本', 'assistant 记 1，工具调用对记 1，其余 0'], 'spine', 14, lh=24)
    box(d, SX, 300, SW, 80, ['chains(items)：call / output 配对', '不配对的链整条跳过，绝不拆开'], 'spine', 14, lh=26)
    box(d, SX, 418, SW, 110,
        ['候选过滤', '排除 system / developer / 首条 user / 最新 user', 'reasoning / encrypted_content / item_reference', 'compaction / 图片与附件'],
        'spine', 14, lh=26)
    box(d, SX, 566, SW, 80, ['选前缀边界', '从尾部累计 units ≥ keepRecentUnits'], 'spine', 15, lh=26)
    box(d, SX, 684, SW, 80, ['判定：afterChars ≤ beforeChars × (1 + overhead) ?'], 'dsh', 16, bold=True)
    box(d, SX, 802, SW, 94, ['生成归档片段', 'header + sha256(原文) id + 分片序号 + 原文'], 'tf', 15, lh=26)
    box(d, SX, 934, SW, 80, ['返回 { items, beforeUnits, afterUnits, stats }'], 'tf', 15, lh=26)
    box(d, SX, 1052, SW, 66, ['幂等：片段自带 header → 再次进入直接跳过'], 'note', 14)

    for y1, y2 in [(158, 196), (262, 300), (380, 418), (528, 566), (646, 684),
                   (764, 802), (896, 934), (1014, 1052)]:
        arrow(d, CX, y1, CX, y2)

    box(d, 850, 684, 400, 80, ['否 → 放弃折叠', '返回 undefined（fail-open，原样转发）'], 'guard', 15, lh=28)
    arrow(d, 800, 724, 850, 724, dash=True, color='#dc2626')

    box(d, 850, 196, 400, 372,
        ['守卫清单（缺一即回滚）', '',
         '① 配对守卫   call/output 不可拆', '② 协议守卫   reasoning 不可转文本',
         '③ 字节守卫   膨胀超限即放弃', '④ 幂等守卫   归档不套归档',
         '⑤ 辅助守卫   purpose=compaction 跳过', '⑥ 位置守卫   bili 活跃时不走 stream'],
        'note', 14, lh=42)

    caption(d, 40, 1136, '除重试深度外，全部步骤都是纯函数：同一 items[] 必得同一结果，保证上游前缀缓存与重放稳定。')
    img.save(os.path.join(OUT, 'flow-fold.png'))
    return img.size


# ─────────────────── Diagram C: mode selection ───────────────────
def diagram_modes():
    W, H = 1360, 1020
    img = Image.new('RGB', (2560, 1600), 'white')
    img = Image.new('RGB', (W, H), 'white')
    d = ImageDraw.Draw(img)
    title(d, 40, 28, 'TurnFold v2 — 运行模式与互斥决策')

    # top: detection
    box(d, 470, 92, 420, 90, ['启动 / 每请求：探测压缩器', 'ctx.compaction 存在？bili 活跃？'], 'dsh', 16, lh=28)

    # three detection sources
    box(d, 40, 220, 400, 116, ['① DSH 内置', 'ctx.compaction 服务是否已挂载'], 'dsh', 15, lh=28)
    box(d, 480, 220, 400, 116, ['② bili 运行时', '__BILI_DSH_COMPACTION_VERDICT__', 'Symbol.for(native-fetch-intercept)'], 'bili', 14, lh=28)
    box(d, 920, 220, 400, 116, ['③ bili 配置', 'egressTransforms 含 turnfold 条目'], 'bili', 15, lh=28)
    for x in (240, 680, 1120):
        arrow(d, 680, 182, x, 220, dash=True, color='#94a3b8')

    # decision
    box(d, 470, 384, 420, 90, ['选择 placement', '二者皆无 → stream；bili 活跃 → egress'], 'tf', 16, bold=True, lh=28)

    # outcomes
    box(d, 60, 540, 380, 150,
        ['mode = stream', '无外部压缩器', '折叠 messages[]', '内置压缩器照常工作（若挂载）'], 'tf', 15, lh=30)
    box(d, 490, 540, 380, 150,
        ['mode = egress', 'bili 活跃', '折叠 body.input[]', '入站不改，覆盖关系完好'], 'tf', 15, lh=30)
    box(d, 920, 540, 400, 150,
        ['mode = off', '无法确认路由 / 用户关闭', '一律不折叠', '宁可少省，不可破坏'], 'guard', 15, lh=30)
    arrow(d, 600, 474, 250, 540, dash=True, color='#94a3b8')
    arrow(d, 680, 474, 680, 540)
    arrow(d, 760, 474, 1120, 540, dash=True, color='#94a3b8')

    # conflict resolution
    box(d, 60, 750, 1260, 120,
        ['冲突仲裁规则（优先级自上而下，命中即停）',
         '① 用户显式关闭 → off     ② bili 活跃且 stream 已折叠 → 撤销 stream 折叠，转 egress     ③ placement 冲突 → egress 优先'],
        'note', 15, lh=34)

    box(d, 60, 900, 1260, 76,
        ['同一请求绝不双折：stream 阶段折过 → egress 阶段检测到归档 header 直接跳过；egress 折过 → 上游已是最终形态。'],
        'note', 15)

    img.save(os.path.join(OUT, 'flow-modes.png'))
    return img.size


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=OUT, help='Output directory (default: docs/diagrams)')
    parser.add_argument('--font', default=FONT_PATH, help='Path to a font containing the required CJK glyphs')
    args = parser.parse_args()
    OUT = args.output.expanduser().resolve()
    FONT_PATH = args.font
    OUT.mkdir(parents=True, exist_ok=True)
    print('request', diagram_request())
    print('fold', diagram_fold())
    print('modes', diagram_modes())
    print('done')
