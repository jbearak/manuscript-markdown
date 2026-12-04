"""Builds test-cff.otf: an OpenType font with PostScript (CFF) outlines, for
the PDF export's tests, which mustn't depend on the fonts a machine has.

Its glyphs are made up here (blocks, each letter a different width), so the
font is the project's own. Family "Test CFF Sans", style Regular, printable
ASCII and one CJK character (U+4E00), for the CJK fallback. Run with
fontTools installed:  python3 build-test-cff.py
"""
import os
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen

codes = list(range(0x20, 0x7F)) + [0x4E00]
names = ['.notdef'] + ['uni%04X' % c for c in codes]
fb = FontBuilder(1000, isTTF=False)
fb.setupGlyphOrder(names)
fb.setupCharacterMap({c: 'uni%04X' % c for c in codes})

widths, charstrings = {}, {}
for name in names:
    code = int(name[3:], 16) if name != '.notdef' else 0
    width = 500 if code in (0, 0x20) else 1000 if code == 0x4E00 else 400 + (code * 37) % 300
    pen = T2CharStringPen(width, None)
    if code != 0x20:
        # A block with a notch in its top, as wide as the glyph less its sidebearings
        top = 700 if code < 0x61 else 500
        pen.moveTo((50, 0)); pen.lineTo((width - 50, 0)); pen.lineTo((width - 50, top))
        pen.lineTo((width // 2 + 40, top)); pen.lineTo((width // 2, top - 80)); pen.lineTo((width // 2 - 40, top))
        pen.lineTo((50, top)); pen.closePath()
    charstrings[name] = pen.getCharString()
    widths[name] = width

fb.setupCFF('TestCFFSans-Regular', {'FullName': 'Test CFF Sans'}, charstrings, {})
fb.setupHorizontalMetrics({n: (widths[n], 50) for n in names})
fb.setupHorizontalHeader(ascent=800, descent=-200)
fb.setupNameTable({'familyName': 'Test CFF Sans', 'styleName': 'Regular', 'psName': 'TestCFFSans-Regular'})
fb.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200, fsType=0)
fb.setupPost()
fb.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'test-cff.otf'))
