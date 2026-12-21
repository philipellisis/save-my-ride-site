# Save My Ride — Website

Angular frontend + AWS Lambda/DynamoDB/Bedrock backend for Save My Ride's booking site. Airtable
(`Work` table) is the source of truth for appointments; DynamoDB is a read-optimized cache that's
lazily refreshed from Airtable (see "How syncing works" below).

```
frontend/    Angular app (home page + booking wizard)
backend/     Lambda handlers (get-schedule, estimate-repair, create-booking)
shared/      repair-catalog.json — single source of truth for repair types/baseline hours
template.yaml  SAM template: DynamoDB, 3 Lambdas, HTTP API, S3 + CloudFront, ACM cert
scripts/     Deployment + local-dev helper scripts
```

## Prerequisites

- Node.js 20+, npm
- AWS SAM CLI **1.130+** (this template uses the `nodejs20.x` Lambda runtime — if `sam build`
  says `'nodejs20.x' runtime is not supported`, your SAM CLI is too old; upgrade it:
  https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/serverless-sam-cli-install.html)
- AWS CLI v2, configured with credentials that can deploy CloudFormation/Lambda/DynamoDB/S3/CloudFront/ACM
- Bedrock model access for Claude Sonnet enabled in your AWS account/region (Bedrock console →
  Model access). See DEPLOYMENT.md.
- `.env` at the repo root with your Airtable credentials (copy `.env.example`)

If `npm run backend:build` fails with `Cannot find esbuild`, `npm run install:all` should fix it
(a `prebackend:build` hook also runs this automatically). If it still can't find `esbuild` after
that, install it on your system PATH as a fallback: `npm install -g esbuild`.

## Local development

Local dev runs the real backend logic against your **real** Airtable base, a **real** DynamoDB
table, and **real** Bedrock — there's no mocking. Deploy the stack once (see DEPLOYMENT.md) so a
DynamoDB table exists, then:

1. Install dependencies:
   ```
   npm run install:all
   ```

2. Generate `env.json` for the local Lambda runtime from your `.env`:
   ```
   npm run backend:local-env
   ```
   By default this points `TABLE_NAME` at `savemyride-website-appointments` (the table name for
   the default stack name). Pass `-- --table-name <name>` if you used a different stack name.

3. Build the Lambda bundles, then start the API locally (port 3000):
   ```
   npm run backend:build
   npm run backend:local-api
   ```
   Re-run `npm run backend:build` any time you change backend code — `sam local start-api` serves
   whatever was last built, it doesn't rebuild automatically.
   Leave this running. Test it directly if you like:
   ```
   curl http://localhost:3000/schedule
   ```

4. In another terminal, start the Angular dev server (port 4200):
   ```
   npm run frontend:dev
   ```
   `frontend/public/config.json` already points at `http://localhost:3000` for local dev — no
   changes needed. Open http://localhost:4200 and walk through the booking wizard: vehicle/repair
   → AI estimate → pick a time → confirm. A successful booking creates a real record in your
   Airtable `Work` table.

## Editing the repair catalog

`shared/repair-catalog.json` is the single source of truth for the repair dropdown and the
baseline hours given to Bedrock as context. Edit it, then re-run `npm run frontend:dev` /
`npm run frontend:build` (a `prestart`/`prebuild` hook copies it into `frontend/public/`
automatically).

`memberCovered` on each entry says whether the membership agreement (Section 4) covers that job's
labor. Members are quoted parts only for covered jobs and full labor for the rest.

## Memberships

The site sells the same Vehicle Care Membership the Auto Work Portal enrolls in the shop: the same
Square subscription plan and the same Airtable **Subscriptions** table, so members show up in the
portal's Subscriptions screen no matter where they signed up.

- `/membership`: sign-up page. The customer fills in their details, reads the agreement
  (`shared/membership-agreement.html`, filled in as they type), picks Option A or B, signs by typing
  their name and initials, and enters a card in Square's Web Payments form. `POST /membership` then
  finds or creates the Square customer, saves the card, charges the Option A fee, starts the
  subscription, and writes the Subscriptions row with the signed agreement (HTML) attached.
  If the subscription can't be created after the fee was charged, the fee is refunded automatically.
  If Airtable fails after the customer is enrolled, Discord gets a "needs attention" message with the
  signed agreement attached.
- Every estimate includes member pricing. Non-members see "Save $X with a membership", with the monthly
  price and a sign-up link that opens in a new tab.
- Members "log in" with their phone number OR email (`POST /membership/verify`; Airtable row + live
  Square status). This is deliberately not a secure login: the only thing it ever returns is the
  year/make/model of each covered vehicle, never a name, contact details, VIN, or billing info.
- A membership covers one vehicle, so member pricing applies only when the quote is for one of the
  member's cars. Logged-in members pick their car from their member vehicles on the quote. Any other
  car gets the standard price plus an "add this car" offer.
- Each additional car is its own membership, signed up through the same form with a card. Logging in
  never lets anyone charge an existing card. The server only refuses enrolling the same car twice.
- Bookings re-check the membership and the vehicle on the server before recording member pricing in the
  Work record's QuotedAmount and Notes.
- Membership config comes from `.env` (see `.env.example`): the same Square token, plan id, sign-up
  fee, and sales tax rate as the portal's Settings, plus the Square **application id** (public, for
  the card form) and the Subscriptions table id. Local dev defaults to the Square sandbox.

The agreement wording follows the portal's `agreement.md` (version 3.0). If the terms change, update
`shared/membership-agreement.html` along with the portal's copy.

## Online bill pay

`/pay` lets any customer pay a job online. One search box takes any part of a name or car ("smi", "civic",
"2015 honda"). Each word is matched against the Work table's `CustomerName`, `Year`, `Make` and `Model`. A job
is listed if any word hits, and the best matches come first. Only jobs that aren't `Paid` or `Archived` and
still have a balance are searched, up to 15 results. Each result shows only a masked name ("Jane S."), the
car, the appointment date and the amounts, and the customer picks the one they're paying.

The money follows the Auto Work Portal's job board exactly:
- `QuotedAmount` is the pre-tax, all-inclusive price.
- The total due is `QuotedAmount` plus `SALES_TAX_RATE`. Square doesn't add tax to API charges.
- The balance is the total due minus `AmountPaid + TaxesPaid`.

`POST /pay` works out that balance on the server from Airtable and charges it with the Square card
form. It then splits the charge back into subtotal + tax, adds it to `AmountPaid`/`TaxesPaid`, and
checks `Paid` + `Archived` once the job is paid in full. It also appends a "Paid online" line with the
Square payment id to `Notes` and posts to Discord. Guard rails:
- A per-job lock in DynamoDB stops double charges.
- A job with a Terminal checkout in progress at the shop can't be paid online.
- If the balance changed since the customer looked, nothing is charged and they're shown the new amount.

## Abuse protection

- Bookings never trust a price from the browser. `POST /bookings` looks up the quote saved when the
  customer got their estimate (same car, services and description) and prices the job from that. If none
  is found, it uses standard shop pricing and flags it in Notes. It also re-checks that the time is in
  shop hours (Eastern time), at least 24 hours away and at most 60 days ahead.
- Every endpoint that writes or charges has per-IP hourly limits. Bookings and bill payments also have an
  overall hourly cap, and the whole API is throttled at 10 requests/second (burst 20) in `template.yaml`.
- CloudFront adds AWS's managed security headers (HSTS, no framing, nosniff, referrer policy).

## Deploying

See [DEPLOYMENT.md](DEPLOYMENT.md) for the full first-time setup (Bedrock model access, SAM
deploy, ACM certificate validation, and pointing Cloudflare DNS at the site). After the first
deploy, redeploy anytime with:

```
./scripts/deploy.ps1
```

(`./scripts/deploy.ps1 -SkipBackend` if you only changed the Angular app.)

Merging to `main` deploys automatically (`.github/workflows/deploy.yml`); see "Automatic deploys" in
DEPLOYMENT.md for the two GitHub secrets it needs.
