"""Builds test-cid-cff.otf: an OpenType font whose PostScript outlines are a
CID-keyed CFF font with two font dicts (FDArray), as a CJK font's are, for
the PDF export's tests. Its glyphs are made up here, so the font is the
project's own.

A and C use font dict 0 and B font dict 1. Each glyph is a call of local
subroutine 0, which is a block in font dict 0 and a triangle in font dict
1, so a subset that gives a glyph the wrong font dict draws it wrongly.
C starts a range of the FDSelect, after B's.
Family "Test CID Sans", style Regular. Run with fontTools installed:
python3 build-test-cid-cff.py
"""
import os
from fontTools.cffLib import FDArrayIndex, FDSelect, FontDict, PrivateDict, SubrsIndex
from fontTools.fontBuilder import FontBuilder
from fontTools.misc.psCharStrings import T2CharString

names = ['.notdef', 'cid00001', 'cid00002', 'cid00003']
fds = [0, 0, 1, 0]
fb = FontBuilder(1000, isTTF=False)
fb.setupGlyphOrder(names)
fb.setupCharacterMap({ord('A'): 'cid00001', ord('B'): 'cid00002', ord('C'): 'cid00003'})
# Name-keyed first, made CID-keyed below
fb.setupCFF('TestCIDSans-Regular', {'FullName': 'Test CID Sans'},
            {n: T2CharString(program=['endchar']) for n in names}, {})
fb.setupHorizontalMetrics({n: (600, 50) for n in names})
fb.setupHorizontalHeader(ascent=800, descent=-200)
fb.setupNameTable({'familyName': 'Test CID Sans', 'styleName': 'Regular', 'psName': 'TestCIDSans-Regular'})
fb.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200, fsType=0)
fb.setupPost()

cff = fb.font['CFF '].cff
top = cff.topDictIndex[0]
shapes = [
    [50, 0, 'rmoveto', 500, 'hlineto', 700, 'vlineto', -500, 'hlineto', 'return'],  # a block
    [50, 0, 'rmoveto', 500, 0, 'rlineto', -250, 700, 'rlineto', 'return'],  # a triangle
]
top.FDArray = FDArrayIndex()
privates = []
for shape in shapes:
    private = PrivateDict()
    private.defaultWidthX = 600
    private.nominalWidthX = 0
    private.Subrs = SubrsIndex()
    private.Subrs.append(T2CharString(program=shape))
    fd = FontDict()
    fd.Private = private
    top.FDArray.append(fd)
    privates.append(private)
top.FDSelect = FDSelect(format=3)  # ranges, as CJK fonts have (fontkit reads format 0 only after CharStrings)
top.FDSelect.gidArray = fds
top.ROS = ('Adobe', 'Identity', 0)
top.CIDCount = len(names)
del top.Private
for name, fd in zip(names, fds):
    cs = top.CharStrings[name]
    # Subroutine 0's number, less the bias of a CFF with fewer than 1240
    cs.program = ['endchar'] if name == '.notdef' else [-107, 'callsubr', 'endchar']
    cs.private = privates[fd]
fb.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'test-cid-cff.otf'))
