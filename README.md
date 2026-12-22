# ClaimsFlow marketing website

The marketing site for ClaimsFlow, by VisynTech (Visyn Technologies). Built with React 18, TypeScript, Vite, Tailwind CSS, Framer Motion, react-hook-form with zod, and react-helmet-async.

**The website is one page.** The menu jumps to its sections, and privacy, terms and photo credits open in the footer. It is prerendered to static HTML, once per language, so the output in `dist/` runs on any static host.

It used to have more pages. `scripts/old-pages.mjs` lists their addresses and the section each one now goes to. Vercel redirects them, and on other hosts `404.html` does it.

## Setup

Requires Node 20.19 or newer.

```bash
npm install
cp .env.example .env   # then fill in the values
npm run dev            # http://localhost:5173
```

## Scripts

| Script                 | What it does                                                         |
| ---------------------- | -------------------------------------------------------------------- |
| `npm run dev`          | Dev server with hot reload                                           |
| `npm run build`        | Type-check, build, prerender each language, write sitemap and robots |
| `npm run preview`      | Serve the production build locally                                   |
| `npm run typecheck`    | TypeScript check only                                                |
| `npm run lint`         | ESLint, including accessibility rules                                |
| `npm run format`       | Format everything with Prettier                                      |
| `npm run format:check` | Check formatting without changing files                              |

`npm run preview` sends unknown URLs to the home page. A real static host serves `404.html` for them.

## Environment variables

These are read at build time, so rebuild after changing them. They end up in public code, so never put a secret in them.

| Variable             | Required | Purpose                                                                                                                     |
| -------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| `VITE_FORM_ENDPOINT` | Yes      | URL that receives the booking form as a JSON POST. Without it, the form opens a ready-written email to the contact address. |
| `VITE_SITE_URL`      | Yes      | Public address, with no trailing slash. Used for canonical links, Open Graph tags, sitemap and robots.txt.                  |
| `VITE_SITE_BASE`     | No       | The folder the site sits in on its host, such as `/claimflow`. Leave empty at the root of a domain.                         |
| `VITE_ANALYTICS_SRC` | No       | Analytics script URL. Off when empty. When set, a cookie notice appears and the script loads only after consent.            |

Each POST has a `form` field set to `demo-request` or `pilot-application`, depending on what the visitor chose, a `timeZone` field with the visitor's time zone (such as `Asia/Tokyo`), plus the submitted values. Any non-2xx response shows the error state, along with the direct email address.

## Editing copy

All copy lives in typed files in `src/content/`. Change the text between the quotes and leave the rest alone. TypeScript will flag a mistake when you run `npm run typecheck`.

| File                    | Covers                                                    |
| ----------------------- | --------------------------------------------------------- |
| `site.ts`               | Contact details, menu, footer, buttons, cookie notice     |
| `home.ts`               | Every section except the demo, questions and booking form |
| `booking.ts`            | The booking section and its form                          |
| `faq.ts`                | The questions                                             |
| `legal.ts`              | Privacy and terms, in the footer                          |
| `src/demo/scenarios.ts` | The interactive demo's claims, documents and wording      |

### Honesty rules for copy

ClaimsFlow is pre-pilot. Until that changes, do not add customer logos, testimonials, case studies, ratings, usage statistics, performance figures, certification claims or named vendor integrations. Keep sample data obviously fictional, and labelled "Sample data". Photographs must never suggest a customer or a real claim handled by ClaimsFlow. Say "AI-assisted", never "fully automated". Use British spelling. The site sells to insurers in any country, so keep product copy and sample data free of any one country's currency, law or document names. Facts about the company, such as being based in Harare, are fine. Never claim compliance with a country's law.

## Languages

The site is published in English, plus chiShona, isiNdebele, Kiswahili, isiZulu, Hausa, Yorùbá and Amharic. English lives at `/`, and the others at `/sn/`, `/nd/`, `/sw/`, `/zu/`, `/ha/`, `/yo/` and `/am/`. Each is a separate prerendered build, and `npm run build` makes them all.

- **Covered so far:** everything on the translated page except the privacy notice and terms. The demo, industries and questions are English only, so translated pages leave them out.
- **To add a language:** copy a file in `src/i18n/locales/`, translate it, and add the language to `languages.ts`. Anything left out shows in English.
- **To preview one locally:** `VITE_LANG=sn npm run dev`, or `npm run build` and serve `dist/` with a static server.
- **Right-to-left scripts,** such as Arabic and Tigrinya's neighbours in Arabic script, are not supported yet and need layout work first.

**The translations are unreviewed drafts.** They can be reached through the language picker, but `reviewed: false` in `languages.ts` keeps them out of search results and the sitemap. Have a native speaker with insurance knowledge check each one, then set `reviewed: true`.

## Look and feel

**The website uses two colours: warm ivory (#FBFAF6) and soft charcoal (#141414).** Secondary text and rules are softer blends of the two, photos are in colour, and everything is set in Quicksand, with pill buttons and rounded cards. The colours are the `--c-*` variables under `.site` at the top of `src/styles/index.css`; the website's `<body>` carries that class. **The app stays black and white, and nothing else:** no greys and no tints, photos are grey, headlines are Big Shoulders Display, body text is Instrument Sans, and pen notes are Reenie Beanie (its fonts are pinned in `vite.app.config.ts`).

- **State is shown by shape, never by colour.** A problem is a solid block in the opposite colour, or bold text. Something received has a tick. Optional or waiting is dashed.
- The palette is at the top of `src/styles/index.css`. It has two versions, white and black, and the old names (`ok`, `danger`, `primary`) point into it. Do not add a colour or an opacity such as `/50` to a class, because that makes grey.
- `ink` is a black band, `sun` a white band with rules, and `daylight` and paper are always white.
- `img` is grey everywhere. The document viewer in the app opts out with `true-colour`, because a handler has to see evidence as it was sent.
- The car in the hero is `elephant-car-cutout`, and its documents are drawn by `CurvedPaper`. The scrolling papers in "How it works" take their places from the `spots` table in `HowItWorks.tsx`. That section holds still while it scrolls on screens that match the `pin` variant in `tailwind.config.ts`.
- The sections alternate black and white. The demo, `Industries` and the FAQ are English only; translated pages show `ClassesOfLoss` and `WhoFor` instead. The documents in `industriesSection` follow the checklists in `server/industries.ts`, so change them together.
- `.stamp` is a rubber stamp. `.pen` is the pen.
- The hero's load animation is the only motion that runs without being asked. Keep it that way.

## Photos

Photos live in `public/photos`, each in several widths. `src/content/photos.ts` records each one's size, alt text, author, source and licence, and the photo credits in the footer are built from it. To add one, put the WebP files in `public/photos`, add its entry to `photos.ts`, and use `<Photo id="..." sizes="..." />`. CC BY photos must keep their credit, so do not remove a photo's entry while it is still in use.

## Placeholders to fill in

Placeholders appear in dashed amber boxes on the dev server only, and disappear once the value is set. The built site simply leaves them out, so check this list before launch.

- [ ] **Phone number**: `contact.phone` in `src/content/site.ts`
- [ ] **Postal address**: `contact.postalAddress` in `src/content/site.ts`
- [ ] **LinkedIn URL**: `contact.linkedinUrl` in `src/content/site.ts`
- [ ] **Privacy notice**: `src/content/legal.ts` holds a plain-language draft marked as such. Have a lawyer review it, and cover visitors from other countries, such as the EU and UK
- [ ] **Terms of use**: also a draft in `src/content/legal.ts`, for a lawyer to review
- [ ] **Form endpoint**: set `VITE_FORM_ENDPOINT`. Until then, forms open a ready-written email to `contact.email`
- [ ] **Domain**: set `VITE_SITE_URL`. The default, `https://claimsflow.example`, is not a real address

### Check before launch

These describe commitments the business has to stand behind. They came from the brief or were written for it, so confirm they are accurate:

- "We'll reply within one working day" (`booking.ts`)
- The security points, while the product is in development (`securityTeaser` in `home.ts`)
- Selling outside Zimbabwe: that you can really offer in-country hosting, pilots, working hours and support in the markets you target
- Photo licences in the footer, against each source page. They came from Wikimedia Commons and the Openverse index
- The people in photos. The licences cover the photographer's rights, not the permission of anyone pictured, especially the mechanic (`mechanic`) and the crowd on First Street (`first-street`). Your own photos are better wherever you can get them
- The "Cause of loss: elephant" joke in the hero (`heroFile` in `home.ts`), and whether it suits your buyers

## Deploying

The website and the app are hosted on Vercel as **two Vercel projects made from this one repository**. Both use `vercel.json`, which runs `scripts/vercel-build.mjs`. The `CLAIMSFLOW_PART` environment variable picks what a project builds, with `site` or `app`. The script writes Vercel's prebuilt output (`.vercel/output`) itself, so each project gets its own headers and routes. To check a build locally, run `CLAIMSFLOW_PART=site node scripts/vercel-build.mjs` and look in `.vercel/output`.

**The website on Vercel:** add a new project in Vercel, import the repository, and add `CLAIMSFLOW_PART=site` along with the website's variables (`VITE_FORM_ENDPOINT`, and `VITE_SITE_URL` once you have your own domain). Without `VITE_SITE_URL`, canonical links use the project's production domain.

The old GitHub Pages copy at https://don2209.github.io/claimflow/ still works. `npm run deploy:pages` updates it. Once the Vercel site is live, you can delete the `gh-pages` branch to retire it.

For any other host, run `npm run build`, then publish `dist/`. With your own domain, set `VITE_SITE_URL` and leave `VITE_SITE_BASE` empty.

- **Netlify**: import the repository. `netlify.toml` sets the build and headers. Add the environment variables in site settings.
- **Other static hosting** (cPanel, S3, nginx, Apache): upload the contents of `dist/`. Serve `/path` from `/path/index.html`, serve `404.html` for missing pages, and cache `/assets/*` for a long time, since those filenames are hashed.

## Project structure

```
src/
  components/   Reusable UI: Button, Card, Tabs, Accordion, Navbar, Photo, form fields
  sections/     The sections of the page
  demo/         The interactive demo and its sample scenarios
  content/      All copy
  styles/       Design tokens (CSS variables) and base styles
  lib/          Helpers: forms, motion, deferred hydration, site settings
scripts/        Prerender step, which also writes sitemap.xml and robots.txt
public/         Favicons, web manifest, Open Graph image, photos/
```

Design tokens are CSS variables in `src/styles/index.css`, exposed to Tailwind in `tailwind.config.ts`. Adding the `ink` class to an element gives that element and its contents the dark palette, in either theme.

## The ClaimsFlow app

The product itself lives in `server/` (API, database, AI) and `app/` (the screens). The website above is separate.

- **Host it on Vercel:**
  1. Add a second Vercel project from this repository, with `CLAIMSFLOW_PART=app`.
  2. In the project's Storage tab, create a **private** Blob store and connect it. That adds `BLOB_READ_WRITE_TOKEN`. A public store will not work.
  3. From the Marketplace, add **Turso** and create a database. That adds `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
  4. Add these variables:
     - `DATA_ENCRYPTION_KEY`: a long random string. Keep a safe copy, because without it stored documents cannot be opened.
     - `CRON_SECRET`: a random string of 16 or more characters.
     - `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
     - An AI key: `ANTHROPIC_API_KEY`, or `GEMINI_API_KEY` with `GEMINI_PAID=true`.
  5. Under Settings → Functions, put the function region next to the Turso database's region. For users in southern Africa, Turso's Frankfurt with Vercel's `fra1`, or Vercel's `cpt1` with the nearest Turso region, keeps every page fast.
  6. Deploy.
- **Plan:** Vercel's Hobby plan is for non-commercial use, so run the insurer's app on Pro. The schedule runs every minute (`CLAIMSFLOW_CRON`, default `* * * * *`), which Hobby refuses at deploy time. For a Hobby trial, set `CLAIMSFLOW_CRON=0 6 * * *`. Uploads are still read straight away. To check the claims inbox every minute on Hobby, have a free outside scheduler such as cron-job.org call `GET /api/cron/tick` every minute with the header `Authorization: Bearer <CRON_SECRET>`. The app replies at once and does the work after, so a scheduler that gives up after 30 seconds is fine.
- **How it runs on Vercel:**
  - The screens are static files on Vercel's CDN, and every `/api` request goes to one Node function (`server/vercel.ts`).
  - Vercel refuses request bodies over 4.5 MB, so the browser sends each file straight to the private Blob store. The app then checks the file, stores an encrypted copy and deletes the original (`server/uploads.ts`).
  - Documents are read after the reply, within the function's 300-second limit. Each minute, `/api/cron/tick` checks the inbox, reads anything still waiting, puts back work that was cut off, applies the retention period and clears abandoned uploads.
  - Several copies of the function can run at once, so work, locks and sign-in limits live in the database, not in memory.
- **After deploying:** sign in, then open Settings and press "Test the AI connection". Then open a claim using the fictional documents in `samples/motor-claim/`.
- **Run it locally:** run `npm run server:dev` and `npm run product:dev`, then open http://localhost:5180. The first sign-in details are printed in the server's terminal unless you set `ADMIN_EMAIL` and `ADMIN_PASSWORD`. `npm run product:build` then `npm start` runs the built version. Without the Turso and Blob variables, it keeps a SQLite file and the encrypted documents under `DATA_DIR`, and runs the scheduled work itself every minute.
- **Industries:** an Owner chooses one under Settings, then Industry: insurance claims, bank and microfinance loans, law firm matters, freight and customs, property, or staff onboarding. It sets the wording, document types, checklists, comparisons and what the AI looks for. Each industry keeps its own files, and switching back brings them back. Everything for an industry is in `server/industries.ts`. The checklists are starting points: have someone in the field, and in the country, review them before use. The website introduces all six, with insurance first.
- **Clients:** `/start` (or the older `/claim`) is the public page where a client uploads documents with no sign-in and nothing to fill in, only a consent tick. The claim opens once a usable file arrives, and the AI takes the name, contact details, class, policy and dates from the documents. More can be added through that claim's private link. It allows 5 new claims an hour per address, 100 a day, and 500 public uploads a day (`PUBLIC_DOCUMENTS_PER_DAY`).
- **Claim summary:** `server/insights.ts` works out the quote comparison, cover dates, timeline and claim value by rules, with no AI. The AI only lines up the same work across differently worded quotes and suggests next steps. It never chooses a quote, and any price it gives that the quote doesn't show is dropped. A rule flags an invoice, receipt or quote whose lines don't add up to its total.
- **Claims inbox:** someone allowed to manage the inbox enters only the email address and password in Settings. ClaimsFlow works out the IMAP server (known providers, MX records, then `mail.` and `imap.` under the domain) and tries ports 993 and 143, requiring encryption on both. The server, port and folder can still be set under More options. Each sender gets an automatic reply with the claim reference and the documents received (on by default, switched off in Settings). It goes through `SMTP_*` when set, otherwise through the inbox's own mail server on port 465 or 587 with the same login. Only the claim's own contact gets the upload link. Automatic messages, mailing lists and no-reply addresses never get a reply, and each sender gets at most 5 an hour.
- **File types:** PDF, JPEG, PNG, WebP, HEIC (Gemini only), Word (`.docx`, `.doc`), Excel (`.xlsx`), `.txt` and `.csv`. Pictures inside `.docx` files are read; pictures inside old `.doc` files are not.
- **Settings:** `.env.product.example` lists them. Email sending is optional, and switches on when its settings are added. A manager connects the claims inbox in the app, under Settings.
- **Tests:** `npm test` runs the whole system against a stand-in AI service, so it proves the plumbing, not the quality of the AI's reading.
- **Storage:** one database (Turso on Vercel, or a SQLite file locally) and the encrypted documents (a private Vercel Blob store, or a folder under `DATA_DIR`). Many organisations can share one deployment, walled off from each other.
- **Database changes:** numbered migrations in `server/migrations.ts` run once at start-up and are recorded in `schema_migrations`. Add a new number; never edit one that has run. Lists filter on stored columns (`status`, `stage`, `assigned_to`) with indexes, and search uses an FTS5 index (`claims_fts`), so they stay fast with large volumes.

### Demo data (local only)

`node --disable-warning=ExperimentalWarning scripts/demo-data.ts` fills a local database with six months of realistic data:
- six client organisations, one per industry, plus your own organisation;
- people, teams, files, documents, flags, requests, intake items, notes, tasks, decisions, offers, bills and walls;
- vendors and their jobs, usage, invoices and a few server errors.

Every document is stored as already read, so nothing is sent to the AI. Demo people and vendors sign in with `demo-password-2027`; your own login is unchanged.

Add `--remove` to take all of it out again. Removal only touches what the script added. The script refuses to run when `TURSO_DATABASE_URL` is set.

### Organisations, people and permissions

- **Organisations:** every row carries `org_id`, and each request runs inside its organisation (`withOrg` in `server/db.ts`). A platform administrator (the first account) adds organisations under Organisations, choosing the industry and a 2 to 6 letter code that starts every file reference (`OMN-2026-00001`). The Owner gets a one-time link to choose a password. Suspending an organisation stops its people signing in. A company's client page is `/start?org=CODE`.
- **User types:** each person has one user type (`roles`), which sets:
  - what they can do: the permissions in `server/permissions.ts`;
  - which files they see: their own, their team's (including the teams under it), or all, optionally limited to some file types;
  - which details are hidden: ID numbers, contact details, bank details, amounts. The server masks them in every view and export, so they never reach the browser.
  New organisations start with Owner, Manager, Team leader, the industry's officer, Intake clerk and Auditor, all editable except the Owner.
- **The hierarchy:** a manager adds people under People and teams and can only give what they hold themselves: no permission they lack, no wider file scope. They manage only the people below them or in their teams. There is always at least one Owner. Checks live in `server/access.ts`.
- **Adding a person:** the person gets a one-time link, valid for 7 days, to choose a password. It is emailed when email sending works, and is shown to the manager to copy in any case.

### From email to allocation (`server/intake.ts`, `matching.ts`, `lifecycle.ts`, `requests.ts`, `allocation.ts`)

1. **Intake:** each email or upload is recorded in `inbound`. It joins a file when it is a reply to our email, or names a file reference, or names a policy or other reference that matches one file clearly. An email that clearly starts something new opens a file. Anything unclear waits under Intake with the likely files and their reasons, so a person attaches it, opens a new file or sets it aside. Correspondence never counts as new work.
2. **Validation:** a file missing required documents has status `validating` and waits under "Waiting on documents".
3. **Requests:** ClaimsFlow drafts the request for what is missing. A person approves and sends it by default (Requests, "How requests go out"), or it goes automatically. Reminders follow after a set number of days, and the request closes itself when the documents arrive.
4. **Allocation:** a complete file becomes `ready`. With automatic allocation on, it goes to the eligible person with the lightest load (hard files count 3, medium 2, simple 1, divided by their capacity) or by turns. Specialisations, team routing by file type, roles allowed hard files, an open-file limit and the away switch narrow the choice. Anyone allowed to allocate can move a file at any time. Allocating an incomplete file needs a written reason, and every move is in the audit trail.

### Daily work, oversight and security

All of this uses the industry's own words, so it reads right for a loan, a matter or a shipment as well as a claim.

- **Turnaround targets** (Settings, `server/sla.ts`): an Owner sets a target in days for all files, and optionally per file type, counted in working days or calendar days. Each file gets a due date. Its person is reminded when the chosen share of the time is used. When the time runs out, the person, their team leader and those who allocate are told, once. The desk has Overdue and "Due in a day" filters, and the due date shows on every file.
- **Notifications** (`server/notify.ts`): the bell lists files given to you, mentions, tasks, deadlines and decisions waiting for approval. Each person can also have them emailed (Settings, "Sign-in and security").
- **Notes, tasks and mentions:** every file has notes, where `@Name` tells that colleague, and tasks with a person and a due date. Only people who can see the file are told. My work lists your tasks, decisions waiting for you and overdue files.
- **Decisions and approval limits** (`server/decisions.ts`): a person records Accept, Accept in part, Decline or Refer elsewhere, with an amount and reasons. Each user type has an approval limit (a team leader 100,000, an officer 10,000 by default). A decision above the person's limit waits for someone whose limit covers it and who can see the file. Nobody approves their own decision, and a rejection needs a reason. A manager cannot give a user type a higher limit than their own.
- **Reports** (Reports, with Excel export): files opened and handed over by week, average days to hand over, the share handed over on time, overdue files, each person's load, file types and decisions. They respect each person's file scope and hidden details.
- **Your own fields** (Settings): an organisation adds fields every file records (text, number, date, choice, yes/no), can make them required, show them on the desk and mark them sensitive, so user types that hide that kind of detail never see them. They appear in exports.
- **Branding** (Settings): the organisation's name, logo and colour appear in the app and on the pages clients use.
- **Sign-in security:**
  - two-step sign-in with any authenticator app, with 10 one-time recovery codes; an Owner can require it for everyone, and a manager can reset it for a person who lost their phone;
  - "Forgot your password?" emails a link valid for an hour, and using it signs out every other session;
  - sign-in with Google or Microsoft once the `GOOGLE_*` or `MICROSOFT_*` settings are added (see `.env.product.example`); it never creates accounts;
  - each person sees where they are signed in and can sign out any session, or all others.
- **Bulk work:** tick files on the desk to give them to someone, take them back or hand them over at once.

### The commercial desk (`server/commercial.ts`, `server/offers.ts`, `server/routes/commercial.ts`)

Each industry offers its client something and negotiates it. The numbers are always worked out on the server, so what was approved is exactly what the client sees, and the client never sees cost, margin, income or salary bands.

| Industry | Offer | Guardrail | Extra tools |
| --- | --- | --- | --- |
| Law firm | Fee proposal: phases × rate card hours, fixed, capped or estimate, with included, excluded and assumed work | Margin floor | Conflict checks, ethical walls, client volume tiers, comparable matters, bills and realisation |
| Insurance | Settlement offer (assessed loss less excess, salvage, betterment) | The maker's approval limit | Walls, comparables |
| Lending | Loan offer with instalment and yearly schedule | Minimum rate; instalment share of income | Walls, comparables |
| Customs | Clearing quote: duty, VAT, excise, agency fee, landed cost | Minimum agency fee | Volume tiers, bills, walls, comparables |
| Property | Lease offer with yearly increases and deposit | Most discount on advertised rent; rent share of income | Walls, comparables |
| Hiring | Job offer with package | Top of the salary band | Walls, comparables |

- **Rounds:** a draft is finished; inside the guardrails it is ready to send, outside them it waits for someone with `offers.approve` (never its maker). Sending puts it on the client's private link and emails them. The client accepts, declines or counters with an amount and a note, giving their name. A counter is answered with a new round. Staff can record an answer given by phone. Every step is in the audit trail and the trail on the file.
- **Law firm pricing:** the rate card (rate and cost an hour per role) and margin floor are set under Pricing, "Rate card and guardrails". Each type of matter starts from phase templates. Comparable matters (agreed fees on the same type) give a median, range and confidence. Volume tiers are set per client; only bills recorded on their matters this year count, net of write-offs. Pricing, "Insight" shows win rate, margin, what is given away in negotiation and realisation, and warns where a type of matter is underpriced or leaking.
- **Walls:** a wall around a client hides all of their files from everyone not named on it, Owners included, everywhere: desk, search, reports, exports, notifications and the API (`scopeWhere` in `server/access.ts`).
- **Conflict checks:** search every file for names, including walled ones, and show only the reference, where the name appears and the status. The outcome (clear, conflict, waived) is recorded on the matter.
- **Permissions:** `offers.make`, `offers.approve`, `pricing.manage`, `walls.manage`, `conflicts.check`. Anyone whose user type hides amounts does not see the desk.
- **Webhooks:** `offer.sent` and `offer.answered`.

### The platform: plans, billing and health (`server/platform.ts`, `server/routes/platform.ts`)

Platform administrators get a **Platform** page. It shows each client's health and usage but never opens their files.

- **Overview:** monthly recurring revenue, money outstanding and overdue, people, documents and AI cost this month, and server errors. It also shows documents and new files per day for 30 days, the clients that need a look and why, and the busiest clients.
- **Clients:** health, plan, people and usage for every client, with filters for "needs a look", "in trial" and "suspended".
  - Each client has its own page: six months of usage, limits, owners, invoices and recent errors. From there you can change the plan, trial, billing email and a note, suspend the client, or make an invoice by hand.
- **Health** flags a client when any of these happens:
  - documents have been stuck for over 30 minutes;
  - an invoice is overdue;
  - the trial ends within 7 days, or has ended;
  - documents could not be read or webhooks failed this week;
  - there were server errors today;
  - a plan limit is 85% used;
  - nobody has signed in for 14 days.
- **Plans** set a price, a trial, limits (people, files, documents, storage) and overage prices.
  - Adding a person over the people limit is refused (402).
  - Files and documents are never refused; anything over the limit is billed.
- **Invoices** cover the plan plus overage. One is made per client per month, on days 1 to 3, for the month before.
  - A month spent wholly in the trial is free.
  - Invoices are emailed to the billing email, or to the Owner if there is none. Mark each one paid or void.
- **Usage metering** counts AI calls and tokens, emails and API calls per client per month. AI cost uses the per-million-token prices under Platform, Settings.
- **The client's side:** Owners see their plan, usage bars, invoices and billing email under Settings, Plan and billing, and can ask for a different plan.

### Support access (`server/support.ts`)

Support sees a client's files only after an Owner allows it under Settings, Support access.

- The Owner chooses **look only** or **look and act**, for 1, 4, 24 or 72 hours, and can end it at any moment. Ending it takes support out at once.
- The administrator then presses **Enter as support** on the client's page. A banner stays on every page until they press **Leave**.
- **Look only** refuses every change.
- **Look and act** can do everything except manage people, user types, walls and integrations.
- Every entry, exit and change goes into the client's own audit trail. Walls still apply.

### Outside vendors (`server/vendors.ts`, `server/routes/vendors.ts`, `server/routes/vendorPortal.ts`)

Assessors, valuers, outside counsel, transporters and contractors work through their own pages at `/vendor`. Each industry names them in its own words.

- **Vendor accounts:** one account per email works for every client that uses them.
  - A client adds a vendor under the vendor page in the menu, and the vendor gets an emailed link (valid 14 days) to choose a password.
  - Pausing a vendor stops them acting on that client's work.
- **Sending work:** on a file, **Outside work** sends a job with a service, instructions, a due date and the documents the vendor may see.
  - The vendor sees only the file reference, the person, the subject and those documents.
  - Each document they open is written to the audit trail.
- **The vendor accepts or declines,** optionally with a quote. Their reports go straight into the file, are read like any document, and are marked as that job's. They then hand in the work and send an invoice.
- **The client** approves the invoice or sends it back with a reason, marks it paid, and completes the job with a 1 to 5 rating.
- The vendor page shows each vendor's open work, completed jobs, on-time share, turnaround and approved spend.
- **Permissions:**
  - `vendors.manage` covers the directory;
  - `jobs.assign` covers sending and settling work.

### API and webhooks (Integrations)

People allowed to manage integrations create API keys and webhooks under Integrations. Keys are shown once and stored only as a hash.

- **API:** send `Authorization: Bearer cf_…` to `/api/v1`. Each key allows 120 requests a minute.
  - `GET /api/v1/files?status=&updated_since=&cursor=`: 50 files a page, with `next` as the cursor for the following page.
  - `GET /api/v1/files/{ref}`: one file with its documents, checklist and person.
  - `POST /api/v1/files` (write keys): opens a file from `{ person, reference, subject, email, phone, class }`.
  - `POST /api/v1/files/{ref}/notes` (write keys): adds a note.
- **Webhooks:** ClaimsFlow posts JSON `{ event, at, data }` to your `https://` address for `file.created`, `file.status_changed`, `file.allocated`, `document.added`, `request.sent` and `decision.made`. Each post carries `X-ClaimsFlow-Event` and `X-ClaimsFlow-Signature: t=<unix time>,v1=<hex>`, where `v1` is HMAC-SHA256 of `<t>.<body>` with the webhook's secret. Check it, and refuse posts older than five minutes. Failed posts are retried after 1, 5, 30, 120 and 720 minutes. Addresses on private networks are refused.
