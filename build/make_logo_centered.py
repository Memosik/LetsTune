from pathlib import Path

from PIL import Image

from make_brand import load_glyph, centered

here = Path(r"D:\VBridge PC\vbridge-desktop\build")
glyph = load_glyph()

# Same folder as the used logo asset: centered white glyph on transparent.
logo = centered(glyph, 1024, 0.9)
logo.save(here / "logo.png")
# Preview on the app's dark background.
preview = Image.new("RGBA", (1024, 1024), (11, 16, 32, 255))
preview.alpha_composite(logo)
preview.save(here / "logo-preview-dark.png")
# Also next to the original file the user saved it in.
downloads = Path(r"C:\Users\artur\Downloads")
logo.save(downloads / "logo-centered.png")
preview.save(downloads / "logo-centered-dark.png")
print("centered logo written")
