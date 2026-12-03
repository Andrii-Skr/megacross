import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/auth";
import {
  canReadDictionaryImages,
  definitionImageError,
  findImageDefinition,
  listDefinitionImages,
  parseDefinitionImageId,
  storeDefinitionImages,
} from "@/lib/definitionImages";
import { readWordImageUpload } from "@/lib/readWordImageUpload";
import { getImageWriteAccess } from "@/lib/reviewImageAccess";
import { getNumericUserId } from "@/lib/user";
import { apiRoute } from "@/utils/appRoute";

export const GET = apiRoute<unknown, { id: string }>(
  async (_req, _body, params, user) => {
    if (!(await canReadDictionaryImages(user?.role ?? null))) return definitionImageError(403, "FORBIDDEN");
    const id = parseDefinitionImageId(params.id);
    if (id === null) return definitionImageError(400, "INVALID_DEFINITION_ID");
    const definition = await findImageDefinition(id);
    if (!definition) return definitionImageError(404, "DEFINITION_NOT_FOUND");
    return NextResponse.json({ success: true, images: await listDefinitionImages(definition.word_id, id) });
  },
  { requireAuth: true },
);

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return definitionImageError(401, "UNAUTHORIZED");

  try {
    const access = await getImageWriteAccess(req, session.user);
    if (!access) return definitionImageError(403, "FORBIDDEN");
    const id = parseDefinitionImageId((await params).id);
    if (id === null) return definitionImageError(400, "INVALID_DEFINITION_ID");
    const definition = await findImageDefinition(id, access.wordConstraints);
    if (!definition) return definitionImageError(404, "DEFINITION_NOT_FOUND");
    const upload = await readWordImageUpload(req, access.photoArea);
    if (upload instanceof NextResponse) return upload;
    return await storeDefinitionImages({
      opredId: id,
      wordId: definition.word_id,
      images: [upload],
      createdBy: getNumericUserId(session.user),
    });
  } catch (error) {
    console.error("Could not load the definition for image upload", error);
    return definitionImageError(500, "UPLOAD_DB_READ_FAILED");
  }
}
