import { prisma } from "@/lib/db";

export async function restoreDictionaryWord(wordId: bigint, actorId: number | null) {
  const audit = actorId == null ? {} : { updateBy: actorId };
  await prisma.$transaction(async (tx) => {
    await tx.word_v.update({
      where: { id: wordId },
      data: { is_deleted: false, ...audit },
    });
    await tx.opred_v.updateMany({
      where: { word_id: wordId, is_deleted: true, deletedWithWord: true },
      data: { is_deleted: false, deletedWithWord: false, ...audit },
    });
  });
}

export function setDictionaryDefinitionDeleted(id: bigint, isDeleted: boolean, actorId: number | null) {
  return prisma.opred_v.update({
    where: { id },
    data: {
      is_deleted: isDeleted,
      deletedWithWord: false,
      ...(actorId == null ? {} : { updateBy: actorId }),
    },
    select: { id: true },
  });
}
