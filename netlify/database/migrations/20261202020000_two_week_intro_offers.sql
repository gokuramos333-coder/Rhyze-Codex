UPDATE "Product" SET "isPublic" = false, "availabilityEnd" = LEAST("availabilityEnd", CURRENT_TIMESTAMP), "updatedAt" = CURRENT_TIMESTAMP
WHERE kind = 'INTRO_TRIAL' AND "priceCents" = 700 AND "trialDays" = 7 AND "billingInterval" = 'ONE_TIME';

-- The previous website treats these IDs as ordinary class packs. Activate the offers after cutover.
INSERT INTO "Product" (id, name, slug, description, kind, "priceCents", "includedCredits", "isUnlimited", "eligibleCategoryIds", "displayOrder", "updatedAt", "isActive")
VALUES ('intro-three-classes', 'Three-class intro', 'intro-three-classes', 'Open to new clients. If the $7 trial was your only paid studio plan, you also qualify after 30 days away. Three standard classes at $13 per class, valid for 14 days from the first booked class. One payment.', 'CLASS_PACK', 3900, 3, false, '{}', 1, CURRENT_TIMESTAMP, false),
       ('intro-unlimited-two-weeks', 'Unlimited two-week intro', 'intro-unlimited-two-weeks', 'Open to new clients. If the $7 trial was your only paid studio plan, you also qualify after 30 days away. Unlimited standard classes for 14 days from the first booked class. One payment.', 'CLASS_PACK', 6900, NULL, true, '{}', 2, CURRENT_TIMESTAMP, false);

CREATE UNIQUE INDEX "Purchase_one_open_two_week_intro" ON "Purchase" ("userId")
WHERE "productId" IN ('intro-three-classes', 'intro-unlimited-two-weeks') AND status = 'PENDING';
