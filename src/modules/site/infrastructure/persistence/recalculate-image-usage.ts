import type { Prisma } from '@/generated/prisma/client';
import {
  imagesInUse,
  type SectionContent,
  type SiteSectionType,
} from '@/modules/site/domain/site-sections';

/**
 * O leitor único de "em uso" (Imagens do site RN08; Lista de presentes RN02;
 * decisão 375, T8), pela conexão recebida: a capa, as seções e as fotos dos
 * presentes, também os da lixeira. Roda depois da escrita, na mesma transação,
 * com o casamento travado.
 */
export async function recalculateImageUsage({
  client,
  weddingId,
  now,
}: {
  client: Pick<Prisma.TransactionClient, 'wedding' | 'section' | 'gift' | 'siteImage'>;
  weddingId: string;
  now: Date;
}): Promise<void> {
  const wedding = await client.wedding.findUniqueOrThrow({
    where: { id: weddingId },
    select: { coverImageId: true },
  });
  const sections = await client.section.findMany({
    where: { weddingId },
    select: { type: true, contents: { where: { locale: 'pt-BR' }, select: { content: true } } },
  });
  const gifts = await client.gift.findMany({
    where: { weddingId, imageId: { not: null } },
    select: { imageId: true },
  });
  const inUse = [
    ...imagesInUse({
      coverImageId: wedding.coverImageId,
      sections: sections.map((section) => ({
        type: section.type as SiteSectionType,
        content: (section.contents[0]?.content ?? {}) as SectionContent,
      })),
      giftImageIds: gifts.flatMap(({ imageId }) => (imageId ? [imageId] : [])),
    }),
  ];
  await client.siteImage.updateMany({
    where: { weddingId, status: 'ready', id: { in: inUse }, unusedSince: { not: null } },
    data: { unusedSince: null },
  });
  await client.siteImage.updateMany({
    where: { weddingId, status: 'ready', id: { notIn: inUse }, unusedSince: null },
    data: { unusedSince: now },
  });
}
