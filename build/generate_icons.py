"""Generate the VBridge desktop icon and tray image (no external assets)."""
from pathlib import Path
from PIL import Image, ImageDraw

HERE = Path(__file__).parent


def make(size: int) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    s = size / 64
    # background rounded square with a subtle vertical gradient
    radius = int(15 * s)
    for y in range(size):
        t = y / size
        r = int(139 + (109 - 139) * t)
        g = int(92 + (40 - 92) * t)
        b = int(246 + (217 - 246) * t)
        d.line([(0, y), (size, y)], fill=(r, g, b, 255))
    # round the corners via mask
    mask = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    img.putalpha(mask)

    # shield outline
    pts = [(32, 10), (51, 17), (51, 34), (32, 55), (13, 34), (13, 17)]
    pts = [(int(x * s), int(y * s)) for x, y in pts]
    d.line(pts + [pts[0]], fill=(255, 255, 255, 245), width=max(2, int(3 * s)), joint="curve")
    # check mark
    d.line([(int(23 * s), int(32 * s)), (int(30 * s), int(39 * s)), (int(42 * s), int(25 * s))],
           fill=(255, 255, 255, 255), width=max(2, int(4 * s)), joint="curve")
    return img


icon = make(256)
icon.save(HERE / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
make(32).save(HERE / "tray.png")
print("icons written")
