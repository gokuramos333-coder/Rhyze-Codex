# Gift certificates and first-visit offers at Rhyze

People are asking to buy gifts now. A buyer can pay once without joining. The recipient can spend the gift alongside their membership. New clients can choose a two-week introduction when they want one.

## Gift Certificates

Add **Gift Certificates** to the public desktop and mobile menus. Show the three packages with their standard value, sale price, savings and validity after claim.

| Standard classes | Studio events | Price | Regular value | Savings | Use after claim |
|---:|---:|---:|---:|---:|---|
| 8 | 6 | $280 | $380 | $100 | 3 calendar months |
| 0 | 6 | $150 | $180 | $30 | 3 calendar months |
| 4 | 2 | $120 | $160 | $40 | 2 calendar months |

Every studio event qualifies regardless of ticket price. Each event credit covers one standard admission for the recipient, subject to seat availability. Include studio events sold through special event pages. Display that policy at purchase and at claim.

The buyer chooses a package and enters their name, cell and email, plus the recipient’s full name and number. Offer email delivery to the buyer, or studio mailing to the buyer or recipient. Collect a postal address only when mailing is requested. Proposed launch policy is studio-paid domestic postage with no promised arrival date. Stripe collects payment once. After confirmed payment, Rhyze emails the receipt and a separate printable, forwardable PDF or persistent secure download link. The gift shows the package, redemption instructions and unique code. The studio mails the same certificate, with the same code, from a paid-order queue and records when it was mailed. The buyer controls when the recipient hears about the gift.

The owner approved the page design and a claim deadline of one year from the New Jersey purchase date, followed by the full two- or three-month service window. The exact anniversary remains eligible through the end of that local day (February 28 in a non-leap year for a February 29 purchase). An unclaimed gift after the deadline keeps the amount originally paid as studio credit. Before enabling sales, verify that both online and staff claims honor the paid credit after the promotional window. Use the confirmed payment timestamp for digital copies, reprints and resends. Display the purchase date and deadline on the certificate and disclose the terms before purchase. The recipient signs in or creates their own account, completes normal booking requirements and confirms activation before the clock starts. Staff can help a recipient claim through an audited action. Names and phone numbers help staff identify the intended recipient. A verified recipient phone match or staff verification handles wrong numbers without silently crediting another account. The proposed launch rule allows a gift for another person. Disclose this before payment and offer staff correction for buyer or recipient details. Owner decision: whether to allow buyers to purchase these discounts for themselves as well. Resends reuse the certificate. The package remains usable through its displayed last day in New Jersey studio time, with month-end clamping. Show the exact last date before the recipient confirms. The class or event itself must take place by that date, including for reschedules and waitlist promotions.

Show separate class and event balances under the recipient’s account. At booking show the eligible balances and let the member choose. Show which balance will be used before confirming. Default to existing unlimited coverage when available, otherwise to the eligible balance expiring first. Return eligible cancellations to their original gift balance, subject to its original expiry. Existing booking rules handle late cancellations, and any applicable recipient fee requires the recipient’s own payment method and consent. The buyer’s payment method is never attached to the recipient. Gift purchase, claim and booking must preserve the member’s subscription price, renewal date and existing credits.

Use a single paid order and claim record per purchase, with durable fulfillment and email deduplication. Protect against duplicated payment notifications, repeated claims, competing bookings, and exhausted capacity. Do not let a declined, pending or refunded payment issue a usable gift. Show staff delivery status and tools to resend, mark mailed and review refund/dispute cases. For a full pre-claim refund void the code. Upon a full refund or payment dispute after claim, immediately freeze remaining gift credits against new bookings. Route adjustments on used gifts to staff, preserving the ledger and existing bookings until reviewed. Restore the available balance only after the payment is reinstated and the case is reconciled. Do not expose full codes in logs or public order lookups.

## Intro offers and flyers

Show two optional, one-time purchases for new clients only. **3 standard classes for $39 · $13 per class** and **14 days of unlimited standard classes for $69**. Neither auto-renews. Show both at signup and in pricing, and let clients continue without buying one. Keep the homepage “Start Your Intro Trial” button and link it directly to both new offers. Remove the public seven-day offer from the home page, old marketing and checkout links, public catalog, social landing pages and public checkout. Existing purchases keep their original terms. Messages for each new offer must state its own term and limits.

Proposed rules for launch are one paid intro per person across both new offers and the old seven-day pass. An account registration or buying someone a gift does not use eligibility. Prior attendance, a prior studio access purchase or a prior intro makes a client ineligible. Check eligibility before taking payment and at fulfillment. Resolve two competing checkouts without creating two usable intros or retaining payment for an unfulfilled offer.

The first confirmed standard class booked using the offer sets day one to that class’s scheduled studio date. If it is scheduled for December 8, both offers run December 8–21 inclusive, even if the purchase or reservation was made December 2. Browsing, waitlisting and failed bookings do not start the clock. An eligible cancellation before activation that leaves no future bookings resets the start. Otherwise preserve the original window so a rebooking or a no-show cannot repeatedly restart it. Validate the date of the class itself at booking, promotion from a waitlist, rescheduling and check-in. The three-class offer also stops when its three credits are used.

Proposed fee policy is to present the two new offers with their own cancellation terms. No automatic $10 card charge for a late cancellation or a no-show on either new offer. For the three-class intro, a late cancellation or no-show uses the reserved class. Display the cutoff before booking. The legacy flyer retains its existing terms and consent. Staff may validate a physical $7 flyer through December 31, 2026, at 11:59 p.m. New Jersey time. Enforce the cutoff on new staff grants and keep later access valid for a flyer properly issued by that date. A stale public link must never issue the legacy offer.

## Release and verification

Build from the production revision, currently 133ff14. Verify in a preview with test payments and a test mailbox. Cover guest payment, distinct buyer and recipient, certificate delivery, both mailing destinations, claim races, refunds, all event booking entry points, and a monthly member booking with each balance. Verify unchanged subscription controls and charge amounts. Exercise the ordering and limits of both intros, end-of-month, DST and year boundaries, excluded events, retries, new-client eligibility, existing seven-day access and the manual flyer deadline. Show the owner the working checkout, sample PDF and booking flow before enabling sales.

The owner chose online claim with staff help and all studio events. The proposals on postage, self-gifting, eligibility, cancellation terms and clock resets are identified above for review. Technical choices such as signed download handling and the exact queue implementation belong to the builder.

## Examples from other studios

Avea Pilates lets the recipient activate a class package by redeeming a gift with continuing value. Rhinebeck Pilates lets buyers email themselves a certificate to print and also offers physical certificates. [Avea Pilates](https://aveapilates.com/gift-cards/) · [Rhinebeck Pilates](https://rhinebeckpilates.com/holiday-gift-certificates/)
