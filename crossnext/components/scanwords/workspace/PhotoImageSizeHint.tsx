import {
  buildPhotoImageResolutionRecommendations,
  PHOTO_IMAGE_RATIO_TOLERANCE,
  type PhotoAreaSize,
} from "@megacross/cross-clues";
import { useTranslations } from "next-intl";

export function PhotoImageSizeHint({ area }: { area: PhotoAreaSize }) {
  const t = useTranslations();
  const resolutions = buildPhotoImageResolutionRecommendations(area)
    .map(({ width, height }) => `${width}×${height}`)
    .join(", ");

  return (
    <div className="grid gap-1 rounded-md border border-sky-500/25 bg-sky-500/5 p-2 text-xs">
      <div>
        {t("scanwordsTemplateSetupImageRequirements", {
          width: area.width,
          height: area.height,
          tolerance: PHOTO_IMAGE_RATIO_TOLERANCE * 100,
        })}
      </div>
      <div className="text-muted-foreground">{t("scanwordsTemplateSetupImageRecommended", { resolutions })}</div>
    </div>
  );
}
