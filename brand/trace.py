"""Traces brand/source/chimp.png into the three layers of brand/mark.svg (fur, face, eye glints)."""
import numpy as np, potrace
from PIL import Image
from scipy import ndimage as ndi
im = np.asarray(Image.open('brand/source/chimp.png').convert('RGB')).astype(int)
cols = {'bg': (254,198,98), 'sq': (254,219,153), 'fur': (160,74,18), 'face': (243,162,36)}
names = list(cols); C = np.array([cols[n] for n in names])
d = ((im[:,:,None,:]-C[None,None])**2).sum(-1); lab = d.argmin(-1)
fur = lab == names.index('fur'); face = lab == names.index('face'); pale = (lab == names.index('sq')) | (lab == names.index('bg'))
# highlights: small pale blobs fully inside the head
head = ndi.binary_fill_holes(ndi.binary_closing(fur | face, iterations=2))
blobs, n = ndi.label(pale & head)
sizes = ndi.sum(np.ones_like(blobs), blobs, range(1, n+1))
hl = np.isin(blobs, [i+1 for i,s in enumerate(sizes) if s < 3000])
print('pale blobs inside head:', sorted(int(s) for s in sizes)[:20])
def trace(mask):
    bm = potrace.Bitmap(~mask)
    path = bm.trace(turdsize=20, alphamax=1.0, opticurve=True, opttolerance=0.2)
    out = []
    for curve in path:
        s = curve.start_point; out.append(f'M{s.x:.1f} {s.y:.1f}')
        for seg in curve.segments:
            if seg.is_corner: out.append(f'L{seg.c.x:.1f} {seg.c.y:.1f}L{seg.end_point.x:.1f} {seg.end_point.y:.1f}')
            else: out.append(f'C{seg.c1.x:.1f} {seg.c1.y:.1f} {seg.c2.x:.1f} {seg.c2.y:.1f} {seg.end_point.x:.1f} {seg.end_point.y:.1f}')
        out.append('Z')
    return ''.join(out)
ys, xs = np.where(head); print('bbox', xs.min(), xs.max(), ys.min(), ys.max())
import json
json.dump({'head': trace(head), 'face': trace(face & ~ndi.binary_dilation(fur, iterations=0) if False else face), 'hl': trace(hl),
           'bbox': [int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())]}, open('paths.json','w'))
