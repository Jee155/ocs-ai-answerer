"""Generate the OCS AI Desktop icon (build/icon.ico + build/icon.png).

Run with Python + Pillow:
    python build/make-icon.py
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

S = 1024
HERE = Path(__file__).resolve().parent


def rounded_mask(size: int, radius: int) -> Image.Image:
    m = Image.new("L", (size, size), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return m


def diagonal_gradient(size: int, c1, c2) -> Image.Image:
    """Linear gradient from top-left (c1) to bottom-right (c2)."""
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = (
                int(c1[0] + (c2[0] - c1[0]) * t),
                int(c1[1] + (c2[1] - c1[1]) * t),
                int(c1[2] + (c2[2] - c1[2]) * t),
            )
    return img


def draw_ring(draw, cx, cy, r_out, stroke, fill):
    draw.ellipse((cx - r_out, cy - r_out, cx + r_out, cy + r_out), fill=fill)
    r_in = r_out - stroke
    # punch inner hole using transparent? caller draws on separate RGBA layer
    draw.ellipse((cx - r_in, cy - r_in, cx + r_in, cy + r_in), fill=(0, 0, 0, 0))


def main() -> None:
    # Background: rounded square with blue gradient
    bg = diagonal_gradient(S, (111, 168, 255), (44, 106, 226))
    mask = rounded_mask(S, 232)
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    canvas.paste(bg, (0, 0), mask)

    # Subtle top highlight
    hi = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hi)
    hd.ellipse((-300, -760, 1324, 460), fill=(255, 255, 255, 42))
    hi.putalpha(Image.composite(hi.getchannel("A"), Image.new("L", (S, S), 0), mask))
    canvas = Image.alpha_composite(canvas, hi)

    # Foreground: white ring + check mark
    fg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(fg)
    cx, cy = S // 2, S // 2
    d.ellipse((cx - 372, cy - 372, cx + 372, cy + 372), fill=(255, 255, 255, 255))
    d.ellipse((cx - 286, cy - 286, cx + 286, cy + 286), fill=(0, 0, 0, 0))
    # check mark
    check = [(cx - 148, cy + 6), (cx - 34, cy + 122), (cx + 168, cy - 116)]
    w = 96
    d.line(check, fill=(255, 255, 255, 255), width=w, joint="curve")
    for px_, py_ in (check[0], check[-1]):
        d.ellipse((px_ - w // 2, py_ - w // 2, px_ + w // 2, py_ + w // 2), fill=(255, 255, 255, 255))

    # soft shadow under foreground
    shadow_alpha = fg.split()[3].point(lambda a: int(a * 0.42))
    shadow_col = Image.new("RGBA", (S, S), (15, 48, 120, 0))
    shadow_col.putalpha(shadow_alpha)
    shifted = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    shifted.paste(shadow_col, (0, 28), shadow_col)
    shifted = shifted.filter(ImageFilter.GaussianBlur(22))

    canvas = Image.alpha_composite(canvas, shifted)
    canvas = Image.alpha_composite(canvas, fg)

    # clip to rounded square
    final = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    final.paste(canvas, (0, 0), mask)

    final.save(HERE / "icon.png")
    final.resize((256, 256), Image.LANCZOS).save(HERE / "icon-256.png")
    final.save(
        HERE / "icon.ico",
        format="ICO",
        sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print("wrote", HERE / "icon.ico")


if __name__ == "__main__":
    main()
