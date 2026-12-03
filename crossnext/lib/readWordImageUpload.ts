import { PHOTO_IMAGE_RATIO_TOLERANCE } from "@megacross/cross-clues";
import { NextResponse } from "next/server";
import sharp from "sharp";
import {
  isAspectRatioAllowed,
  normalizeImageMimeType,
  normalizeTargetBounds,
  SCANWORD_WORD_IMAGE_MAX_BYTES,
  sanitizeUploadFileName,
  type WordImageTargetBounds,
} from "@/lib/scanwordWordImages";

const rasterMimeTypes: Record<string, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

function error(status: number, message: string, errorCode: string, details?: Record<string, number>) {
  return NextResponse.json({ success: false, message, errorCode, ...(details ? { details } : {}) }, { status });
}

function isUploadedFile(value: FormDataEntryValue | null): value is File {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<File>;
  return (
    typeof candidate.name === "string" &&
    typeof candidate.type === "string" &&
    typeof candidate.size === "number" &&
    typeof candidate.arrayBuffer === "function"
  );
}

export async function readWordImageUpload(req: Request, reviewArea?: WordImageTargetBounds) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch (formError) {
    console.error("Word image upload failed while parsing multipart form data", formError);
    return error(400, "Invalid image upload request", "UPLOAD_FORM_INVALID");
  }
  const entry = form.get("file");
  const file = isUploadedFile(entry) ? entry : null;
  if (!file) {
    return error(400, "No image file", "UPLOAD_NO_FILE");
  }
  if (file.size <= 0) {
    return error(400, "Empty image file", "UPLOAD_EMPTY_FILE");
  }
  if (file.size > SCANWORD_WORD_IMAGE_MAX_BYTES) {
    return error(413, "Image file too large", "UPLOAD_FILE_TOO_LARGE");
  }

  const originalName = sanitizeUploadFileName(file.name || "image");
  const mimeType = normalizeImageMimeType(originalName, file.type || "");
  if (!mimeType) {
    return error(400, "Unsupported image format", "UPLOAD_UNSUPPORTED_IMAGE_FORMAT");
  }

  let bytes: Buffer;
  try {
    bytes = Buffer.from(await file.arrayBuffer());
  } catch (fileError) {
    console.error("Word image upload failed while reading the uploaded file", fileError);
    return error(400, "Failed to read image file", "UPLOAD_FILE_READ_FAILED");
  }
  let metadata: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    metadata = await sharp(bytes, { failOn: "error" }).metadata();
  } catch (metadataError) {
    console.error("Word image upload failed while reading image metadata", metadataError);
    return error(400, "Failed to read image dimensions", "UPLOAD_IMAGE_DIMENSIONS_INVALID");
  }
  const swapped = [5, 6, 7, 8].includes(metadata.orientation ?? 1);
  const width = metadata.autoOrient?.width ?? (swapped ? metadata.height : metadata.width) ?? 0;
  const height = metadata.autoOrient?.height ?? (swapped ? metadata.width : metadata.height) ?? 0;
  if (!(width > 0) || !(height > 0)) {
    return error(400, "Failed to read image dimensions", "UPLOAD_IMAGE_DIMENSIONS_INVALID");
  }

  const targetWidth = form.get("targetWidth");
  const targetHeight = form.get("targetHeight");
  const targetBounds =
    reviewArea ??
    normalizeTargetBounds({
      width: typeof targetWidth === "string" ? targetWidth : null,
      height: typeof targetHeight === "string" ? targetHeight : null,
    });
  if (targetBounds && !isAspectRatioAllowed({ width, height }, targetBounds)) {
    return error(422, "Image aspect ratio does not match the cluster area", "UPLOAD_IMAGE_BAD_RATIO", {
      imageWidth: width,
      imageHeight: height,
      targetWidth: targetBounds.width,
      targetHeight: targetBounds.height,
      tolerancePercent: PHOTO_IMAGE_RATIO_TOLERANCE * 100,
    });
  }

  const detectedMimeType = metadata.format ? rasterMimeTypes[metadata.format] : mimeType;
  if (!detectedMimeType) {
    return error(400, "Unsupported image format", "UPLOAD_UNSUPPORTED_IMAGE_FORMAT");
  }
  return { bytes, originalName, mimeType: detectedMimeType, width, height };
}
