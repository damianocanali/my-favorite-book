# Promo codes: free access and 15% off

Two separate systems, one word per offer:

| | Web (mybooklab.app) | iPhone and iPad |
|---|---|---|
| Who runs it | Stripe | App Store Connect |
| Where it's typed | "Add promotion code" on the Stripe page | Paywall > Redeem a code, or a link |
| How it's created | `scripts/setup-promo-codes.mjs` | By hand, steps below |

Apple requires its own codes for iOS subscriptions (Guideline 3.1.1), so a
Stripe code can't be typed into the app. But a subscription started on the web
does unlock the app when the same account signs in, and the other way round.

**This repo is public. Never commit a real code.** Use letters and digits only:
App Store Connect doesn't accept dashes.

## Web

The script's header lists every option. Without `--apply` it only prints the
plan. Use the live secret key and the price ids from Vercel.

```bash
STRIPE_SECRET_KEY=... STRIPE_PRICE_FAMILY_MONTHLY=... STRIPE_PRICE_FAMILY_ANNUAL=... \
STRIPE_PRICE_TEACHER_MONTHLY=... STRIPE_PRICE_TEACHER_ANNUAL=... \
node scripts/setup-promo-codes.mjs --free <CODE> --off <CODE>
```

- The free code asks for no card. When it ends, the subscription goes past due
  and the account drops back to the free plan, unless a card was added.
- A free code used on the **annual** plan gives the whole first year.
- Stop a code: Stripe Dashboard > Product catalog > Coupons > the code > Archive.
  People who already redeemed it keep their discount.

## iPhone and iPad

App Store Connect > Apps > My Book Lab > Subscriptions > the group > the
subscription > Subscription Prices > **+** > **Create Offer Codes**.
Needs Account Holder, Admin, App Manager or Marketing.

1. **An offer belongs to one subscription, and so does a custom code.** The same
   word can't cover both Family monthly and Family annual. Pick one, or use a
   second word.
2. Eligibility: tick New and Expired. Add Existing only if current subscribers
   should get it too.
3. Free access: type **Free**, 3 months (1 year is the longest). Tick the box
   that prevents auto-renewal so nobody is charged when it ends.
4. 15% off: Apple has no percentages, only fixed price points. Choose
   **Pay as you go** and the highest price at or below:

   | Subscription | Full price | 15% off | Longest duration |
   |---|---|---|---|
   | Family monthly | $6.99 | $5.94 | 12 months |
   | Family annual | $54.99 | $46.74 | 1 year |
   | Teacher monthly | $13.99 | $11.89 | 12 months |
   | Teacher annual | $109.99 | $93.49 | 1 year |

5. Check everything before Confirm. **An offer can't be edited afterwards.**
6. Open the offer > **Create Custom Codes** > type the word, set the redemption
   limit and end date to match the web code. Allow up to an hour before it works.
7. Copy the redemption link shown on the offer. It works on app versions that
   don't have the Redeem a code button yet.
