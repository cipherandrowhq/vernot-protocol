# Makes the press kit logos in assets/press/ by outlining Geist (Google Fonts woff2) with fontTools.
# pip install fonttools brotli; python3 tools/press-logos.py <geist-700.woff2> <geist-mono-500.woff2> assets/press
# The PNG is rendered from vernot-logo.svg at 2400 px wide with Playwright.
import sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
def outline(path, text, size, x0, y0, track=0, wght=None):
    f = TTFont(path)
    if wght and 'fvar' in f:
        from fontTools.varLib.instancer import instantiateVariableFont
        f = instantiateVariableFont(f, {"wght": wght})
    gs = f.getGlyphSet(); cmap = f.getBestCmap(); upm = f['head'].unitsPerEm
    s = size/upm; x = x0; d = []
    for ch in text:
        g = cmap[ord(ch)]
        pen = SVGPathPen(gs)
        gs[g].draw(TransformPen(pen, (s,0,0,-s,x,y0)))
        d.append(pen.getCommands()); x += gs[g].width*s + track
    return " ".join(d), x - track
G700, GMONO, OUT = sys.argv[1:4]
INK, WHITE, ACC, ACCW, SOFT, SOFTW = "#0c0c0d", "#ffffff", "#087f5b", "#34d399", "#4a4c52", "#a3a6ad"
# The mark is Block V, rounded (chosen 6 Dec 2026): 9 rounded squares on a 5x5 grid, top two rows ink, the rest green.
K = [(0,0),(0,4),(1,0),(1,4)]; GR = [(2,1),(2,3),(3,1),(3,3),(4,2)]
def blocks(cells, s, ox, oy, fill):
    return "".join(f'<rect x="{ox+c*16.5*s:g}" y="{oy+r*16.5*s:g}" width="{14*s:g}" height="{14*s:g}" rx="{3.5*s:g}" fill="{fill}"/>' for r, c in cells)
def vmark(s, ox, oy, ink, acc): return blocks(K, s, ox, oy, ink) + blocks(GR, s, ox, oy, acc)
pad = 8
# wordmark: 40 px mark on the cap height, then VERNOT 56px bold, tracking ~ .02em
vd, vx = outline(G700, "VERNOT", 56, 58, 60, track=1.1)
H = 72
def logo(color, acc=ACC):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {vx+pad:.0f} {H}" width="{vx+pad:.0f}" height="{H}" role="img" aria-label="VERNOT">{vmark(.5, 4, 20, color, acc)}<path fill="{color}" d="{vd}"/></svg>\n'
bd, bx = outline(GMONO, "by Cipher & Row", 22, vx+18, 60)
def lockup(color, soft, acc=ACC):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {bx+pad:.0f} {H}" width="{bx+pad:.0f}" height="{H}" role="img" aria-label="VERNOT by Cipher &amp; Row">{vmark(.5, 4, 20, color, acc)}<path fill="{color}" d="{vd}"/><path fill="{soft}" d="{bd}"/></svg>\n'
mark = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="VERNOT mark">{vmark(.6, 8, 8, INK, ACC)}</svg>\n'
files = {"vernot-logo.svg": logo(INK), "vernot-logo-white.svg": logo(WHITE, ACCW), "vernot-lockup.svg": lockup(INK, SOFT), "vernot-lockup-white.svg": lockup(WHITE, SOFTW, ACCW), "vernot-mark.svg": mark}
import os; os.makedirs(OUT, exist_ok=True)
for n, s in files.items(): open(os.path.join(OUT, n), "w").write(s)
print(vx, bx)
