"""Writes a minimal PDF with text pages (Helvetica, A4), standard library only.

Usage: make_pdf.py OUT PAGES
"""
import sys

out, pages = sys.argv[1], int(sys.argv[2])

objects = []  # bodies, object number = index + 1


def add(body: bytes) -> int:
    objects.append(body)
    return len(objects)


catalog = add(b"")  # filled in below
pages_obj = add(b"")
font = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
kids = []
for n in range(1, pages + 1):
    text = f"BT /F1 36 Tf 72 720 Td (Swarm Keeper test) Tj 0 -60 Td (Page {n}) Tj ET".encode()
    content = add(b"<< /Length %d >>\nstream\n" % len(text) + text + b"\nendstream")
    kids.append(
        add(
            b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 595 842] "
            b"/Resources << /Font << /F1 %d 0 R >> >> /Contents %d 0 R >>"
            % (pages_obj, font, content)
        )
    )
objects[catalog - 1] = b"<< /Type /Catalog /Pages %d 0 R >>" % pages_obj
objects[pages_obj - 1] = b"<< /Type /Pages /Kids [%s] /Count %d >>" % (
    b" ".join(b"%d 0 R" % k for k in kids),
    len(kids),
)

data = bytearray(b"%PDF-1.4\n")
offsets = []
for i, body in enumerate(objects, start=1):
    offsets.append(len(data))
    data += b"%d 0 obj\n" % i + body + b"\nendobj\n"
xref = len(data)
data += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
for off in offsets:
    data += b"%010d 00000 n \n" % off
data += b"trailer\n<< /Size %d /Root %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
    len(objects) + 1,
    catalog,
    xref,
)
with open(out, "wb") as f:
    f.write(data)
