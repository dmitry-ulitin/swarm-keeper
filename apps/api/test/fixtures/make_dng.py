"""Writes a minimal DNG: IFD0 holds a JPEG preview (reduced resolution), SubIFD a tiny raw CFA.

Usage: make_dng.py preview.jpg out.dng WIDTH HEIGHT [ORIENTATION]
"""
import struct, sys

jpeg = open(sys.argv[1], 'rb').read()
pw, ph = int(sys.argv[3]), int(sys.argv[4])
orientation = int(sys.argv[5]) if len(sys.argv) > 5 else None
RW, RH = 32, 24
raw = b''.join(struct.pack('<H', (x * 257 + y * 13) & 0xFFF) for y in range(RH) for x in range(RW))

SHORT, LONG, BYTE, RATIONAL, ASCII = 3, 4, 1, 5, 2
def ifd(entries, start, next_ifd=0):
    """entries: (tag, type, values) -> (bytes, extra) laid out at `start`."""
    entries = sorted(entries)
    n = len(entries)
    head = 2 + n * 12 + 4
    extra = b''
    out = struct.pack('<H', n)
    for tag, typ, vals in entries:
        if typ == ASCII:
            data = vals.encode() + b'\0'; count = len(data)
        elif typ == BYTE:
            data = bytes(vals); count = len(vals)
        elif typ == SHORT:
            data = b''.join(struct.pack('<H', v) for v in vals); count = len(vals)
        elif typ == LONG:
            data = b''.join(struct.pack('<I', v) for v in vals); count = len(vals)
        elif typ == RATIONAL:
            data = b''.join(struct.pack('<II', a, b) for a, b in vals); count = len(vals)
        if len(data) <= 4:
            out += struct.pack('<HHI', tag, typ, count) + data.ljust(4, b'\0')
        else:
            off = start + head + len(extra)
            out += struct.pack('<HHII', tag, typ, count, off)
            extra += data + (b'\0' if len(data) % 2 else b'')
    out += struct.pack('<I', next_ifd)
    return out + extra

# Layout: header(8) | IFD0 | SubIFD | jpeg | raw
def build(ifd0_len, sub_len):
    ifd0_at = 8
    sub_at = ifd0_at + ifd0_len
    jpeg_at = sub_at + sub_len
    raw_at = jpeg_at + len(jpeg) + (len(jpeg) % 2)
    ifd0 = ifd([
        (254, LONG, [1]),                 # NewSubfileType: reduced-resolution preview
        (256, LONG, [pw]), (257, LONG, [ph]),
        (258, SHORT, [8, 8, 8]),
        (259, SHORT, [7]),                # JPEG
        (262, SHORT, [6]),                # YCbCr
        (271, ASCII, 'Swarm Keeper'), (272, ASCII, 'Fixture DNG'),
        *([(274, SHORT, [orientation])] if orientation else []),  # Orientation, as the camera held it
        (273, LONG, [jpeg_at]), (277, SHORT, [3]), (278, LONG, [ph]), (279, LONG, [len(jpeg)]),
        (330, LONG, [sub_at]),            # SubIFDs
        (50706, BYTE, [1, 4, 0, 0]),      # DNGVersion
        (50707, BYTE, [1, 1, 0, 0]),      # DNGBackwardVersion
        (50708, ASCII, 'Swarm Keeper Fixture'),
    ], ifd0_at)
    sub = ifd([
        (254, LONG, [0]),
        (256, LONG, [RW]), (257, LONG, [RH]),
        (258, SHORT, [16]), (259, SHORT, [1]),
        (262, SHORT, [32803]),            # CFA
        (273, LONG, [raw_at]), (277, SHORT, [1]), (278, LONG, [RH]), (279, LONG, [len(raw)]),
        (33421, SHORT, [2, 2]), (33422, BYTE, [0, 1, 1, 2]),
    ], sub_at)
    return ifd0, sub, jpeg_at, raw_at

ifd0, sub, _, _ = build(0, 0)
ifd0, sub, jpeg_at, raw_at = build(len(ifd0), len(sub))
data = b'II*\0' + struct.pack('<I', 8) + ifd0 + sub
assert len(data) == jpeg_at
data += jpeg + (b'\0' if len(jpeg) % 2 else b'')
assert len(data) == raw_at
data += raw
open(sys.argv[2], 'wb').write(data)
