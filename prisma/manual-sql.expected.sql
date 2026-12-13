-- O que as migrations criam em SQL manual e o schema.prisma não expressa.
-- Gerado por "pnpm db:check-migrations --update"; não é aplicado em banco nenhum.

-- AlterTable
ALTER TABLE "public"."wedding_stats" ALTER COLUMN "rsvp_percent" SET DEFAULT 
CASE
    WHEN (guests_total = 0) THEN (0)::numeric
    ELSE round(((100.0 * ((confirmed + declined))::numeric) / (guests_total)::numeric), 2)
END;

-- CreateIndex
CREATE INDEX "idx_guests_party_id_joined_party_at" ON "public"."guests"("party_id" ASC, "joined_party_at" ASC, "id" ASC);

-- AddForeignKey
ALTER TABLE "public"."declared_gifts" ADD CONSTRAINT "declared_gifts_gift_fkey" FOREIGN KEY ("wedding_id", "gift_id") REFERENCES "public"."gifts"("wedding_id", "id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."declared_gifts" ADD CONSTRAINT "declared_gifts_party_fkey" FOREIGN KEY ("wedding_id", "party_id") REFERENCES "public"."parties"("wedding_id", "id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."declared_gifts" ADD CONSTRAINT "declared_gifts_signed_by_guest_fkey" FOREIGN KEY ("wedding_id", "signed_by_guest_id") REFERENCES "public"."guests"("wedding_id", "id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."gifts" ADD CONSTRAINT "gifts_image_fkey" FOREIGN KEY ("wedding_id", "image_id") REFERENCES "public"."site_images"("wedding_id", "id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."guest_responses" ADD CONSTRAINT "guest_responses_signed_by_guest_fkey" FOREIGN KEY ("wedding_id", "signed_by_guest_id") REFERENCES "public"."guests"("wedding_id", "id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."guests" ADD CONSTRAINT "guests_seating_table_fkey" FOREIGN KEY ("wedding_id", "seating_table_id") REFERENCES "public"."seating_tables"("wedding_id", "id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."parties" ADD CONSTRAINT "parties_contact_guest_fkey" FOREIGN KEY ("id", "contact_guest_id") REFERENCES "public"."guests"("party_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."parties" ADD CONSTRAINT "parties_last_signed_by_guest_fkey" FOREIGN KEY ("wedding_id", "last_signed_by_guest_id") REFERENCES "public"."guests"("wedding_id", "id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."rsvp_submissions" ADD CONSTRAINT "rsvp_submissions_signed_by_guest_fkey" FOREIGN KEY ("wedding_id", "signed_by_guest_id") REFERENCES "public"."guests"("wedding_id", "id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."weddings" ADD CONSTRAINT "weddings_cover_image_fkey" FOREIGN KEY ("id", "cover_image_id") REFERENCES "public"."site_images"("wedding_id", "id") ON DELETE SET NULL ON UPDATE NO ACTION;
