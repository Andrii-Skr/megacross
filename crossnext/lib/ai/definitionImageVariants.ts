import sharp from "sharp";

type GeneratedImage = { bytes: Buffer; width: number; height: number };

export async function buildDefinitionImageVariants(square: GeneratedImage): Promise<GeneratedImage[]> {
  const unit = Math.floor(square.width / 5);
  const crops = await Promise.all(
    [
      [5, 4],
      [4, 5],
    ].map(async ([columns, rows]) => {
      const width = columns * unit;
      const height = rows * unit;
      const bytes = await sharp(square.bytes)
        .extract({
          left: Math.floor((square.width - width) / 2),
          top: Math.floor((square.height - height) / 2),
          width,
          height,
        })
        .png()
        .toBuffer();
      return { bytes, width, height };
    }),
  );
  return [square, ...crops];
}
