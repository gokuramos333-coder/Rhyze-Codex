UPDATE "Product" SET "isPublic" = false, "availabilityEnd" = LEAST("availabilityEnd", CURRENT_TIMESTAMP), "updatedAt" = CURRENT_TIMESTAMP
WHERE kind = 'INTRO_TRIAL';

INSERT INTO "Product" (id, name, slug, description, kind, "priceCents", "includedCredits", "isUnlimited", "eligibleCategoryIds", "displayOrder", "updatedAt")
VALUES ('intro-three-classes', 'Three-class intro', 'intro-three-classes', 'New clients only. Three standard classes at $13 per class, valid for 14 days from the first booked class. One payment.', 'CLASS_PACK', 3900, 3, false, '{}', 1, CURRENT_TIMESTAMP),
       ('intro-unlimited-two-weeks', 'Unlimited two-week intro', 'intro-unlimited-two-weeks', 'New clients only. Unlimited standard classes for 14 days from the first booked class. One payment.', 'CLASS_PACK', 6900, NULL, true, '{}', 2, CURRENT_TIMESTAMP);

CREATE UNIQUE INDEX "Purchase_one_open_two_week_intro" ON "Purchase" ("userId")
WHERE "productId" IN ('intro-three-classes', 'intro-unlimited-two-weeks') AND status = 'PENDING';
