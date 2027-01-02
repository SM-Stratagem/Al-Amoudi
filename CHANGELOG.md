# Changelog

What changed, newest first, and what is still to do. Dates are when the
work landed on `main`. Commit hashes point at the change in `git log`.

## What's left

Checked against the code on 2027-01-02. **Waiting on** marks who or what an
item is blocked on; the rest can be built now. Everything to collect and set
up for go-live, besides the data, is in
[docs/GO-LIVE-CHECKLIST.md](docs/GO-LIVE-CHECKLIST.md).

### Before go-live (owner)
- [ ] Set `PF_SECRET_KEY` on Railway (the same value as `NEXTAUTH_SECRET` if that is
      already set); remove `PF_DEMO_PASSWORD` once the real owner can sign in.
      Better Auth is no longer used, so `BETTER_AUTH_SECRET` is not needed.
- [ ] Make the real owner at `/setup` (the demo business data is cleared).
- [ ] Static IP addresses for each shop's Wi-Fi, for check-in.

### Data and integrations
- [ ] **Connect the Wisdom reader**: the reader is built (`reader/`); it needs
      Wisdom's real table and column names in its settings file.
      *Waiting on* Versatile / Al Amoudi IT: SQL Server version, a read-only
      login, the data dictionary (`docs/WISDOM-CONNECT.md` §12). It also reads
      the invoices' e-invoicing status: Wisdom handles UAE e-invoicing.
- [ ] Real exports for every company (sales lines, item master, stock, then
      movements, purchasing, people) and one report to reconcile against.
      *Waiting on* Al Amoudi (`docs/DATA-REQUEST.md`). Their sales lines
      also end the cost × markup estimate: the in-out ledger has no selling
      price column, so nothing in the files held today can replace it.
- [ ] Confirm the real trading names, cities and company layout (`server/structure.ts`).

### Product
- [ ] **Set up email** (owner): pick SMTP (needs Railway's Pro plan) or the
      Resend email API (any plan; verify your domain with Resend) in
      Settings → Email, fill in the sender address, send a test from
      /admin → Messages, then switch on Send email. Change the sender name to
      the trading name before the customer scorecard is switched on.
- [ ] **WhatsApp and SMS through MSG91** (owner; the sending is built): an
      MSG91 account, the WhatsApp Business number connected in MSG91, a code
      template and a message template approved, SMS templates and a UAE
      sender ID approved. Fill them in at /admin → Messages, send a test to
      your own phone, then put each person's number on their sign-in. The
      first real send is also the check of MSG91's request format.
- [ ] **Switch on the mailboxes** (owner; Mail is built): pick the mail domain
      (a subdomain such as mail.essaygroup.ae if the main domain already has
      email), add it in Resend → Domains for sending and receiving (its DNS
      records, the MX record included), add a webhook in Resend → Webhooks to
      `<app address>/api/mail/inbound` for email.received, then fill in
      Settings → Email → Mail domain and Receiving webhook secret (and the
      Resend API key, if not already). Give each person an address in Team &
      access → their panel → Mailbox, and send a test to your own.
- [ ] Try app notifications on a real Android phone and a real iPhone (added
      to the home screen first; iOS 16.4 or later).
- [ ] An AI key on the live site, if Ask AI should answer there.
- [ ] Record the training videos (52 topics, Home → Training) once the real
      data is in, and add each link on the Training page.

### Reliability and operations
- [ ] **Turn on Railway's backups** (owner): Postgres service → Backups tab,
      daily and weekly at least. Then download one copy from /admin and test a
      restore into a new database once.

---

## 2027-01-02: Budgets typed in by hand, and running costs

- **Sales budgets** can be set, changed and cleared on the Budgets page, for
  one month or the same figure over several (up to two years), by company,
  region, part group or customer. Before, only "Suggest from data" could write
  one, and only for next month. The list shows which months ahead are set.
- **Running costs**: a new tab with budget and actual spend per company and
  month, for rent, salaries, marketing and the rest (the list is in Settings →
  Reorder and budget), plus the group's own shared costs. The year so far adds
  up only months that have both figures. Typed in by hand. Only people who set
  budgets and see every shop of a company can read them, downloads included.
- **Budgets has its own switch** in /admin → Features; it was part of Ordering,
  and starts the way Ordering was set.
- **Every number box** now reads "50,000" as fifty thousand. It was read as 50.
  Something that is not a number is pointed out.
- Loading an Al Amoudi file no longer deletes the company budgets people set.
- The activity log records that a running cost changed, never the amounts.

## 2027-01-02: A switch for every feature and every email

- **/admin → Features**: every feature in three phases, one switch each and one
  for the whole phase. Off is off for everybody: the gateway refuses it
  (`feature-off`), its jobs stop, and its pages leave the menu, tabs, phone bar,
  search, Today, the priority lists, downloads and the AI analyst. Nothing is
  deleted. Only `platform.admin` can change them.
  `server/features.test.ts` fails if a new route belongs to no feature, or if
  switching one off would break another feature's page.
- **Email switches** in the same place: a master, and one each for the digest,
  orders to suppliers, the customer scorecard and staff mailboxes. The master
  now stops people's own mailboxes too. What was queued for a kind switched off
  is dropped, not sent late; so is a digest over a day old or anything over three.
- **Email an order to its supplier** from the shipment's page: parts and
  quantities, never prices, and only when somebody presses the button. A
  supplier's contact can now be changed on their page. The WhatsApp customer
  outreach settings, which nothing read, are gone.
- **HR**: warnings (acknowledged by the employee, printable, withdrawn rather
  than deleted), joining and leaving checklists from Settings, and an
  end-of-service estimate with leave earned up to the last day. The pay typed
  into it never leaves the browser. Why somebody was warned, was away or left is
  no longer written to the activity log.
- **Download and print**: every list has a Download button for people who may
  export, and pages print cleanly on A4. Text that a spreadsheet would run as a
  formula is made harmless in every file. The sales and stock downloads now
  need the export permission, like the rest.
- **Fixed in the data**: "Retry all" no longer puts an old held row over a newer
  one, and never swaps a record for a second copy from the same batch; a held stock row no longer empties its shelf in a full snapshot; a month
  that is only part run no longer counts as a whole month of demand.

Never tried for real, for want of an account or a device: sending through
Resend, SES or MSG91, the reader against a real SQL Server, and notifications on
a phone.

## 2027-01-02: Forecasting that fits spare parts, and a sales-gap finder

**Forecasting** (`lib/domain/forecast.ts`, `lib/domain/replenish.ts`)
- Three more methods made for stop-start demand join the back-test, tried
  only where demand is stop-start: **TSB** (lets a dying part fade instead
  of holding its old rate), **ADIDA** and **IMAPA** (sum the months into
  longer periods so the demand can be smoothed).
- Methods are scored on **which way they lean** as well as how far they
  miss, over six months rather than three: one that is steadily high ties
  up stock, one steadily low runs out. The lean is shown on the part.
- **A range, not one number**: for a stop-start part the buffer is read off
  its own history ("in 98% of periods this long, demand was 12 or fewer")
  instead of a bell curve around the average, which holds too little for
  the occasional large order. The reorder explanation says so.
- **Demand the shelf could not serve** (lost sales logged as "the shelf was
  empty") is added back before forecasting, so a stock-out is not read as
  nobody wanting the part.

**Sales → Gaps**
- **Customers:** a part group that at least half the customers of the same
  kind buy and this one does not, with what a buyer typically spends.
- **Shops:** a part selling at two or more shops that another shop neither
  sells nor holds, with what it makes a month where it sells.
- **Bought together:** parts usually on the same invoice, and how many
  times one was sold without the other.
- Each downloads, and is a lead to look at, not a certainty.

Not built, and why: one machine-learning model across all parts, and price
sensitivity. Both need real invoice history with selling prices (Wisdom),
and the model needs a small Python service beside the app.

Checked: tests with known answers for each method, the range, the buffer
and all three kinds of gap.

## 2027-01-02: HR's rules are the company's own

Everything HR had fixed in the code is now in Settings → People and check-in:
- the **kinds of leave** offered (add your own, such as compassionate or
  marriage), which kinds **use up the yearly allowance**, and which may be
  **booked after the fact**;
- the **annual leave** a new employee starts with;
- the **sick pay tiers** the monthly report counts (full pay, then half pay);
- the **papers** kept on file, which ones every employee **must have**, how
  many days before expiry **HR is reminded**, and how far ahead the Papers
  tab looks;
- the **letters** staff can ask HR for, and the **job roles**.
A kind taken off a list keeps its name on requests already made with it.
Annual leave cannot be removed: the balance is about it.

Checked: a test that changes each setting and sees it take effect (a custom
leave kind booked and spent from the balance, a custom paper reminded at the
company's own days, the sick tiers in the monthly report), then resets them.

## 2027-01-01: The owner's questions, for any period (stage 4 of 4)

- **Sales → Margin:** sales and margin by brand, part group, part, customer,
  salesman or shop, for any period, each beside the same number of days just
  before, with a download. Every split adds up to the Sales page's total.
- **A period picker** on Sales by store and the Margin page: last 7 or 30
  days, last month, this quarter, this year, last year, or two dates.
- **Stock → Stock value:** one definition of what the shelf is worth at cost,
  by shop, and the stock with no sale in 3, 6, 12 or 24 months, the most
  valuable first, with a download: the cash tied up.
- **Customers → Gone quiet:** customers quiet for longer than they usually
  leave between orders, biggest accounts first. Judged up to the last day
  their own shop has sales for, so a shop whose figures stop does not make
  its customers look lost. Cash counter accounts are left out.
- Costs and margins are left out, on screen and in the files, for anyone
  without cost.view.
- Training: eight new video topics for the pages added in these four stages.
- Still to do: a part-run month counts as a whole one in "recent demand";
  print layouts; export buttons on the older lists (credit, lost sales).

Checked: 359 tests pass, 0 fail (1 needs Postgres). New tests: every split
equals the sales page's total; no cost for those without it; stock value is
one sum; the rhythm rule. Looked at in the browser on the test data: Margin,
Stock value, Gone quiet, Check the figures, HR Papers and Monthly report.

## 2027-01-01: HR as the company's record (stage 3 of 4)

- **Papers** (People → Papers, and on each person): passport, Emirates ID,
  residence visa, labour card, medical insurance, contract, probation and
  driving licence, each with its number, dates and a scan (PDF or picture,
  5 MB). HR is reminded 60, 30, 14 and 7 days before one runs out. The tab
  lists everything running out in 90 days and counts people with no papers.
- **Monthly report** (People → Monthly report): one line per person for any
  month: working days, days in, absent, annual, sick (split into full pay,
  half pay and unpaid by the UAE tiers), unpaid and other leave, late days,
  hours and overtime. "Download for payroll" gives it as a file. No salary
  is held anywhere: this is days and hours for whoever runs payroll.
- **Working days:** a company weekly day off (Settings), each person's own
  day off and shift start where they differ, and public holidays entered by
  HR. Lateness is measured against the person's own shift.
- **No-shows:** when switched on in Settings, somebody who uses check-in and
  did not check in on a working day is marked absent the next morning.
- **Line managers:** a person's manager is set on their record; the manager
  is told about their leave, sees "My team" in My workplace (who is in
  today, leave waiting) and says whether the shop can cover it. HR sees
  that beside the request and still decides.
- **More kinds of leave:** maternity, parental, bereavement, Hajj and study.
- **Move to another company:** the same record, leave, papers and history;
  their sign-in moves with them.
- To confirm with a labour adviser: the sick-pay tiers (15 / 30 / 45 days),
  the weekly day off, and what happens to leave above the carry-over cap.
  Not built: gratuity and final settlement (no pay is held), warning
  letters, onboarding checklists.

Checked: 355 tests pass, 0 fail (1 needs Postgres); two new HR tests cover
papers, scans, reminders, the monthly figures for a fixed month, no-shows,
transfers and the manager's step. The new screens have not been looked at
in a browser yet.

## 2027-01-01: Ready for Wisdom on day one (stage 2 of 4)

- **The reader is built** (`reader/wisdom-reader.mjs`): reads SQL Server or a
  folder of exports, maps Wisdom's columns to the contract from one settings
  file, checks every row before sending, batches, retries, remembers where
  it got to, and has a dry run. When the login and data dictionary arrive
  only the queries and column names change.
- **A simulator** (`reader/simulate.mjs`) writes ERP-shaped exports for the
  four companies; `server/reader.test.ts` runs them through the reader into
  the figures and checks every shop and month to the fils.
- **One source per shop:** from the first day Wisdom sends a shop's sales,
  the same days loaded from a file or the ledger are removed and later files
  for them refused. The first backfill no longer counts sales twice.
- **Stock snapshots:** a snapshot sent in several batches no longer zeroes
  its own first batch; a whole snapshot also clears lines an older source
  held that it does not list.
- **Data Centre → Check the figures:** each shop's last day of sales, last
  stock count and rows held back, and our sales beside the ERP's own totals
  month by month with the difference. The reader sends the totals; a person
  can type one in from a Wisdom report.
- **Quiet feeds:** the people who manage data are told, once a day, when a
  shop Wisdom feeds stops sending sales, or rows wait in quarantine.
- Still open: a held row replayed by "Retry all" can overwrite a newer
  correction; a row held for a bad field counts as "not in the snapshot".

Checked: 353 tests pass, 0 fail (1 needs Postgres), 7 of them the reader end
to end. Not yet run against a real SQL Server, and the new tab has not been
looked at in a browser.

## 2027-01-01: Figures you can run the company on (stage 1 of 4)

Three reviews of the analytics, the data loading and HR found figures that
were wrong. Fixed here; each has a test.

**Sales**
- A customer's return in Al Amoudi's ledger was priced and ADDED to sales,
  and so was stock sent back to a supplier (about 7.5% of sales on the real
  ledger). A return now takes sales away; stock sent back is a receipt undone.
- A return's cost is negative everywhere, so margin is value less cost on
  every line. Wisdom credit notes had their cost counted twice.
- The monthly table (`fact_month`) is net of returns, so the charts agree
  with the Today tile above them.
- The owner board compared a month with itself on the 1st (and whenever the
  data ran a day behind). The group page's month-to-date now stops at the
  last day sales are held for, as Today does.
- "Recent demand" (stock cover, dead and excess stock, transfers) followed
  the calendar: with figures that stop earlier the window was empty. It now
  ends where the data does. Still to do: the current part-month counts as a
  whole month.
- Excess and obsolete lists kept the 4,000 lines with the most units and
  dropped expensive slow ones. They keep the most valuable 20,000.
- CSV downloads stopped at 500 rows without saying so. They are whole (to
  200,000 rows, newest first, with from/to dates) or refused.
- Incoming orders on the stock pages, and a customer's page, showed other
  companies' figures to someone held to one company.

**Loading files**
- CSV uploads kept the first 2,000 rows and split on every comma. Every
  file is now read on the server, whole (to 100,000 rows), and goes in parts
  of 5,000 with progress; a file too big is refused, never cut.
- "Cash sale" was read as a credit note (it starts with a c). A "Unit cost"
  column was taken as the line's cost.
- Reloading Al Amoudi's ledger deleted what Wisdom or an uploaded table had
  sent for those shops. It keeps them, and the monthly totals are rebuilt
  from everything held.

**HR**
- Nobody decides their own leave, marks their own attendance, corrects their
  own check-ins or changes their own leave balance: a second person does.
- Opening balances: leave already taken and days carried in can be set on a
  person's record (People → the person → Change).
- Someone with no start date had a leave year that never ended. Theirs is
  now the calendar year.
- The sales report put a salesman's name and shop back over HR's changes.
- A leaver's approved future leave stayed on the register.

Checked: 346 tests pass, 0 fail (1 needs Postgres). New tests: returns and
supplier returns, self-approval, opening balances, the calendar leave year.

## 2026-12-30: Every sign-in gets its own mailbox

- Once the mail domain is saved (Settings → Email), everyone with a sign-in
  gets `username@<mail domain>` (from the name when there is no username;
  a taken address gets a number), and every new sign-in gets one the moment
  it is made: in Team & access, from HR's "give a sign-in", and at /setup.
  The message after making a sign-in says which address it got.
- Changing the mail domain moves everyone's address to the new one, keeping
  their mail. A mailbox someone switched off stays off.
- Checked: a test of the addresses, the numbering, a new sign-in and a domain
  move; in the browser, saving the domain gave all 11 people an address and a
  new sign-in showed its own.

## 2026-12-30: Training videos and the go-live checklist

- **Home → Training** (and on the staff phone bar): a slot for a short video
  on every part of the app, 52 topics in seven sections, each shown only to
  people who can open what it is about. A topic says "Coming soon" until
  someone with settings.manage adds its link (https only); Watch opens it in
  a new tab. The topics live in `lib/domain/training.ts`.
- **docs/GO-LIVE-CHECKLIST.md**: everything to collect, decide and do before
  go-live apart from the data: accounts and roles, companies and shops,
  shop Wi-Fi and check-in, email and mailboxes, MSG91, notifications, AI,
  business rules, hosting and backups, go-live steps, and the video list.
- Checked: a test that staff see only their topics, only settings.manage
  saves a link and only https is accepted; the page as the owner (adding a
  link) and as staff on a phone in the browser.

## 2026-12-30: Scanners no longer fill the error log

- The 16 "router state header could not be parsed" errors on /api, /api/auth,
  /app and /settings were automated scanners probing for Next.js flaws: those
  pages do not exist here, and the requests carried a broken
  Next-Router-State-Tree header that Next refuses before any of our code runs.
  The render error hook now leaves out a request Next refused for that header
  (broken, doubled or too large); every other render failure is still logged.
- The hook's import of the error log now names its file in full, as the rest
  of the file does, so the hook can be tested outside Next.
- Checked: a test that a broken header is not logged and a real failure is
  (it failed before the fix); the same requests on a local production build
  wrote nothing to the error log. A proxy that answered 400 was not used: Next
  would copy every request body through it, capped at 10 MB, below our 20 MB
  uploads.

## 2026-12-30: Rows open again on Tasks, Shipments and Parts

- Clicking a row on Tasks, Shipments or Parts did nothing: those pages link a
  row to the same page with ?id= (or ?ref=, ?partNo=), and the table's link
  check accepted only links starting with "/". It now accepts a query on the
  page already open too; anything off the site is still refused.
- Checked: a test of what the check accepts and refuses (it failed before
  the fix); each of the three pages in the browser, rows opening their panel.

## 2026-12-30: A mailbox for each person

- **Mail** (Home → Mail, and on the staff phone bar): each person's own
  address on the mail domain, with Inbox, Sent and Archive, search, reading,
  reply and new email. Only the person can read their mailbox: not the owner,
  not an administrator, not an outside agent with their key.
- **Receiving** through Resend: the signed email.received webhook is checked
  (Svix signature, five-minute window), the body and attachments are fetched
  and kept, and a copy is filed for each person it was addressed to, with a
  notification in the bell and on their phone. A retried event is filed
  once. Mail to an address nobody has is kept, and counted for Team & access.
- **Sending** from the person's own address through the Resend API, as plain
  text; a reply carries In-Reply-To and References so it threads. The audit
  log records that an email was sent, never to whom or what.
- **Safe to read**: an email's HTML is shown in a frame that runs no scripts
  and loads nothing from outside (no tracking pictures); links open in a new
  tab; files always download, never open on the site; an email that failed
  the sender checks (DMARC) carries a warning.
- **Team & access** gives, changes or switches off each person's address; a
  switched-off mailbox keeps its mail. New permission `mail.use`, given to
  every built-in role.
- Not in this first version: sending files, forwarding, formatted (HTML)
  writing, showing outside pictures on request, and shared mailboxes.
  Attachments are kept in the database up to 15 MB an email.
- Checked: tests of the signature, filing, privacy between people, keys,
  downloads, threading and the audit log; the flow on a local Postgres; the
  page, the reader, reply and the Team & access card in the browser, phone
  included. Nothing has been sent to or received from Resend itself.

## 2026-12-30: MSG91, one name, no exports in the repository

- **MSG91 for WhatsApp and SMS**, chosen in /admin → Messages beside Meta
  and Twilio. One auth key serves both. WhatsApp sends approved templates
  from the number connected in MSG91 (a code also fills the copy-code
  button); SMS sends an approved template whose one variable carries the
  code or the message. A message that is not a code is skipped where its
  template is not set. MSG91 can answer 200 with an error in the body; that
  counts as a failure, and the next way to send is tried.
- **ESSAY Control Center everywhere**: the installed app's name (ESSAY on the
  home screen), the sign-in page, the authenticator entry and the email
  sender name's default.
- **Al Amoudi's Excel exports are out of the repository**: their figures live
  in the database, uploaded in the Data Centre. On a developer's machine they
  can sit in `data/` (ignored by git); without them four engine tests are
  skipped. They remain in the git history.
- Checked: a test of the MSG91 request shapes, the 200-with-an-error case and
  that the key never reaches the log; the admin page and the sign-in page in
  the browser. Nothing has been sent to MSG91 itself.

## 2026-12-28: Email is sent

- **Two ways to send**, chosen in Settings → Email: SMTP through any
  mailbox (Microsoft 365, Google Workspace, ZeptoMail), or the Resend email
  API over HTTPS. Railway blocks outbound SMTP below its Pro plan; the API
  works on any plan. Off until somebody switches on Send email.
- **A queue:** every email waits in the database and goes out every 30
  seconds, within the hourly limit, retried on the backoff in Settings and
  given up after the last try. With two instances an email still goes once.
- **Daily digest** at the hour in Settings (07:00 Dubai): each active person
  with an email address gets their open tasks, overdue ones marked, and how
  many notifications they have not read. Nobody with nothing open gets one.
- **Monthly scorecard** (off by default, Settings → Customer outreach): on
  the day set, each active customer's primary contact gets what they bought
  last month, against the same month last year, and the parts they bought
  most. Customers who bought nothing are not written to.
- **/admin → Messages → Email:** whether it is ready and what is missing,
  the queue, the last email given up and why, and a test email.
- Staff codes and notifications still go by app notification, WhatsApp or
  SMS; email does not reach most staff.
- Fixed: the daily clean-up deleted the instance guard's interval marks
  (they hold an interval number, not a time), which left a moment each day
  when a job could run on two instances. Sent and given-up emails are kept 90 days.
- Checked: tests with a stand-in sender; a real SMTP exchange against a
  local test server; the queue, digest, scorecard and clean-up on Postgres.
  The Resend request has not been sent to Resend itself.

## 2026-12-28: More than one instance is safe

- Each background job claims its interval in the database before it runs,
  so with two or more web instances a job still runs once per interval,
  not once per instance. Running a job by hand from /admin is unchanged.
- The stock plan takes a lease in the database, so two instances never
  rebuild it at the same time. A lease left by a crashed instance expires
  after 30 minutes. Before, the lock lived in the process, and a plan that
  failed before it started left it stuck until a restart.
- Still per instance: the API-key limit of 120 requests a minute, so two
  instances allow up to 240 (`server/session.ts`). Sign-in throttling is
  already in the database.

## 2026-12-28: Real selling prices survive a sales report

- Loading or undoing Al Amoudi's sales report re-prices the ledger's sales
  by each shop's markup. It used to overwrite the month's sales value for
  every sale at the shop, so a sale loaded with its real price (a sales
  table in the Data Centre, or Wisdom) was replaced by cost × markup, or
  blanked when no report was held. Now only the ledger's own sales take the
  markup; a real price is kept.
- Checked the open item against the files: the ledger carries cost and
  quantities but no selling price, so the estimate stays until Al Amoudi
  sends sales lines. Other companies' files already load as plain tables
  (sales lines, stock, items) with their own values; only the two Crystal
  reports are read in Al Amoudi's layout. The item now sits under the real
  exports it waits on.

## 2026-12-27: Old shop networks are removed

- A daily job removes a shop Wi-Fi network nobody has checked in from for
  **Settings → People → Remove a store network nobody has checked in from
  for** (default 60 days; 0 keeps them). An address a shop no longer uses can
  pass to somebody else, who could then check in as if at the shop. Each
  removal goes in the activity log and that company's HR is told.
- The networks page still flags a network after 14 quiet days, and now says
  the date it will be removed unless somebody checks in from it first.

## 2026-12-27: Salesmen credited at the shop they sold in

- The daily salesman sheet has one row per salesman per shop the sale was
  rung up in. Somebody who covers both of a company's shops is credited at
  each, instead of everything at their home shop; a row away from home says
  where they usually work. The monthly target shows once, on the home shop's
  row, and "Salesmen who sold" counts each person once.

## 2026-12-27: Docs brought up to date

- `docs/DATA-REQUEST.md`: asks for data to go live, not for a demo; the
  seven real stores with their codes; four companies, not six; roles and how
  sign-ins are made, instead of the eight demo accounts.
- `docs/wisdom-integration-discovery.md`: the connector is the reader that
  pushes batches (built on our side, waiting on Versatile for theirs); the
  implementation status says what is built and what is not.
- `docs/WISDOM-CONNECT.md`: Sabkha's retired code is gone from the company list.
- `docs/screen-and-data-readiness.md`: describes a product that starts empty
  and loads through the Data Centre and Wisdom batches; the validator script
  it named never existed and is replaced by how loading really works; the
  implementation order says what is done.
- `docs/INTEGRATIONS.md`: figures come from loaded data, not the seed.

## 2026-12-27: Schema versions

- Every start records which version of `server/schema.sql` the database was
  brought up to: the number of statements (the file only grows) and a
  fingerprint of them, in a new `schema_meta` table. An older release
  starting against a newer database leaves the record where it was.
- /admin → Maintenance → Health shows the version and warns when the
  database is ahead of the code (an older release was redeployed), or when
  `schema.sql` changed without a new statement (a column written into an
  existing table's definition never reaches a database that has the table:
  add it as `ALTER TABLE … ADD COLUMN` at the end).
- Maintenance no longer says `CRON_SECRET` is missing, on Health or on Jobs
  (the jobs run inside the app now; Jobs says so, or that `PF_JOBS=off`),
  and Health shows the commit, branch and region from Railway's variables.
- Tested on SQLite; on a scratch Postgres two starts record version 272,
  matching the code.

## 2026-12-27: Backups

- **Download a backup** (/admin → Maintenance, platform administrator only,
  never through an API key): every table in one file. Sign-in sessions,
  reset links, one-time codes and recovery codes are left out; passwords stay
  hashed and stored credentials stay encrypted. Each download is audited.
- **Restore** with `scripts/restore-backup.ts backup.json` into a new, empty
  database: one transaction, refuses a database anybody can sign in to
  unless told to replace everything, and moves Postgres's id counters past
  the restored rows.
- **Backup reminder** job: the platform administrators are told once a day
  when no copy has been downloaded for **Settings → Security → Remind when
  no backup has been downloaded for** (default 7 days). It replaces the
  "Daily backup" switch, which did nothing.
- System status and the Security page show when the last copy was taken and
  point at Railway's own backups.
- Checked on SQLite (tests) and on a scratch Postgres: 77 tables and 56,000
  rows restored into a new database with matching counts, and the next id
  after them.

## 2026-12-27: Security review of the work since the audit

An independent review of every change since `7ef69e0` (KPI reach, the API
key limit, password hashing, the jobs, leave changes, the customer list and
search) found no exploitable issue. One narrow race it noted is closed: the
rehash on sign-in now only replaces the hash it just checked, so a password
reset saved at the same moment cannot be put back to the old password.

## 2026-12-27: One customer list, and search everywhere

- **One Customers list.** Accounts and the customer scorecard are one list
  now, with one count and one status per customer. **Show: Relationship /
  Buying** switches the columns: owner, credit and follow-ups, or what each
  customer bought in the last three months, the trend, lost sales and cores.
  Buying ranks everyone in view by sales, as the scorecard did. A Region
  filter is back. The old scorecard address opens the Buying view, and the
  menu has one Customers tab instead of two.
- **Search in the top bar** (Ctrl-K or ⌘K). Finds pages, parts, customers,
  suppliers and people, and only what that person's own pages would show:
  each kind is asked of its own list with their permissions and company
  limit. Enter opens the first result.
- Suppliers' list takes a name or code search.
- Checked by a separate agent (calibrated with a planted difference) and in
  the browser on the test fixture.

## 2026-12-27: Two pages read more plainly

- **Reward scheme:** the sheet's raw formulas fold away under "How the sheet
  worked it out" at the foot of the page; the month notes stay in view.
- **Settings:** the "Read by" line under every field is hidden unless
  **Show what reads each setting** is switched on.

## 2026-12-27: Leave: changes, the register and the leave year

- **HR can change approved leave.** People → Leave → Change: cancel leave
  that has not started, or end any approved leave earlier (they came back
  early). Annual days given back return to the balance, the person is told,
  and the change is in the activity log.
- **Approved leave is on the register.** Each day shows as leave (sick for
  sick leave) on The register. A day the person was actually in stays
  present. Cancelling or shortening takes back exactly those days, and so
  does an employee cancelling their own approved leave.
- **The leave year resets on each person's work anniversary.** Unused annual
  leave carries into the new year up to **Settings → People → Annual leave
  carried into the next leave year** (default 15 days); the rest is dropped.
  Balances show the carried days. The first run only notes when each
  person's year began, so switching it on mid-year takes nothing away; a
  start date HR corrects moves the anniversary without rolling the year.
  People with no start date on file do not reset.
- Checked on SQLite (tests) and a scratch Postgres; the Change dialog was
  used in the browser on the test fixture.

## 2026-12-27: Automatic tasks from priority lists

- When **Settings → Tasks → Create tasks from priority lists automatically**
  is on, every 30 minutes each row at or above the minimum severity
  (default: critical) on a store's list becomes a task for **that store's
  manager**: an employee there with the manager role, still working, with a
  sign-in. They are notified.
- Store lists only: reorder now, stores running empty, lost sales,
  overstock, E&O. Shipments, customers, unmatched codes and overdue tasks
  have no store manager, so they never raise one.
- A store with no manager gets the task unassigned, and the run says how many.
- One task per issue: an open task for the row (made by hand or
  automatically) holds it; after it is closed, the issue can raise another
  only once the repeat days (default 7) have passed.
- Off by default. Switching it on against a full database raises a lot at
  once (214 on the small test fixture), so look over the priority lists first.

## 2026-12-23: Background jobs

Every job that can run today now does. System status lists the rest with
what each one waits on, instead of "not started" with no reason.

- **New:** due-soon and overdue task reminders, customer follow-up reminders
  (each said once, to the person it concerns), the hourly KPI snapshot,
  health alerts to platform administrators (new errors or failed jobs, at
  most once an hour), marking Wisdom batches cut off by a restart as failed,
  and the hourly clean-up of published staged rows.
- **Removed as redundant:** plan lead-times and plan-line pruning (the hourly
  re-plan already reads the settings fresh and rewrites every line), connector
  sync (Wisdom pushes batches; nothing is pulled), and upload clean-up
  (uploads finish in one request; interrupted Wisdom batches are the new job above).
- **Waiting:** email queue, digest and scorecard on an email sender; backup
  check on backups.
- Measure now and the KPI snapshot job share one function.
- Checked on SQLite (tests) and on a scratch Postgres: every job ran `ok`.

## 2026-12-23: Security follow-ups

The four security items left from the audit.

- **KPIs respect access.** Setting, removing, measuring and listing KPIs
  only reaches people whose own access sits inside yours. Before, anyone
  allowed to assign KPIs could set one for anybody in the group, and the
  KPI overview listed every company's people. The reach rule now lives in
  one place (`server/util.ts`), shared with Team & access.
- **API keys are rate-limited.** 120 requests a minute per key, on the data
  routes and `/api/mcp`; past that the key gets 429 with a wait. The count is
  per server process, which is fine while one web instance runs.
- **Stronger password hashing.** scrypt at N=2^15, r=8, p=3 (an OWASP
  setting) instead of the default. Existing passwords keep working and are
  rehashed at the new cost on the next good sign-in.
- **The set-password link's token leaves the address bar** as soon as the
  page reads it, so it is not kept in history or shown on a shared screen.
  Reloading the page after that asks for the link again.

## 2026-12-23: Audit, hardening and speed (`7ef69e0`)

A full pass over the app: every page as every role, every data route, and
SQLite and Postgres side by side.

**Security**
- One trusted rule for the caller's address. On Railway only `X-Real-IP` is
  read, and a forged `X-Vercel-Forwarded-For` is ignored away from Vercel.
- API keys, secrets and recovery codes are no longer kept in the
  idempotency store. An API key cannot mint keys or log people in.
- People without cost access no longer receive cost of sales or purchase
  cost (KPIs and scheme). The KPIs page hides cost charts for them.
- A store- or region-scoped user only sees the companies they actually reach.
- A scoped admin cannot edit a role held by people outside their reach. HR
  cannot record a leaver whose sign-in has more access than HR has.
- Switching two-step off needs a current code or a recovery code.

**Postgres and data correctness**
- Paginated lists have stable ordering and put unknowns last on both databases.
- The replenishment review lists each bucket on its own instead of the first
  1,500 rows.
- Customer concentration uses the full total; quiet accounts read 0, not blank.
- Rebuilding the plan is one transaction.
- Weekly recurring tasks use ISO weeks (old keys still honoured, so no
  duplicates on deploy). Greetings and month ranges use Dubai time.
- The Postgres pool has a 25s statement timeout and survives a dropped
  idle connection.

**Reliability**
- A database outage at boot no longer leaves the site answering 500. The
  jobs retry with backoff; the site recovers when the database does.
- Data on screen refreshes after 30s, old requests no longer overwrite new
  ones, and a failed read raises a message instead of an empty screen.
- Reorder quantities save once when you leave the field, not on every keystroke.

**Speed**
- Icons and the toast host are imported directly. JavaScript per page
  (gzipped): sign-in 344 → 207 KB, dashboard 589 → 375 KB, tasks 587 → 236 KB.

**Housekeeping**
- Removed the `lint` script (`next lint` is gone in Next.js 16). 317 tests.

## 2026-12-17: Railway, Better Auth and phone-code sign-in (`407b171`, `8890c81`, `ce65116`)

- Moved hosting from Vercel and Neon to Railway (web service plus Postgres).
- Better Auth sessions; sign in with a one-time code by SMS or WhatsApp (MSG91).
- Background job runner started from `instrumentation.ts`.
- Closed the gaps the readiness audit found.

## 2026-12-16: Sign-ins, messaging and codes (workstream H)

- Sign in with a username or phone number; email is optional.
- Codes for forgotten password, phone confirmation and setup links.
- Messaging layer: in-app notifications, WhatsApp and SMS; an /admin
  Messages tab, notifications in the service worker, a per-device toggle.
- /admin Sign-ins tab, demo shortcuts (never the administrator), a
  change-password gate, a warning when `PF_SECRET_KEY` is missing.
- Setup can create the platform administrator on a fresh install.
- Fixes from sign-off: whole-month sales tile, shared parts in Wisdom
  batches, clearer labels; the server restarts cleanly after a Wisdom line
  is staged twice.

## 2026-12-15: Readiness audit and streams B–F

- Four-pass readiness audit, written up in `docs/archive/AUDIT.md`.
- **Starts empty:** a new database holds only the structure. First-owner
  `/setup`, and a safe "Clear business data" console.
- **HR (B):** add employee, edit job and shop, record a leaver, give a
  sign-in. Wi-Fi check-in that holds (IPv6, trusted addresses, one tap one event).
- **Resilience (C):** the app survives outages; maintenance console.
- **Navigation (D):** menu in five sections, related pages as tabs, a home
  and a phone bar per role.
- **Honest numbers (E):** empty reads as "no data", not zero; one
  definition per shared figure; sales by store.
- **Wisdom ingestion (F):** batches go through one checked, idempotent pipeline.

## 2026-12-13 – 14: Al Amoudi's real data, KPIs and people

- Al Amoudi's figures read from their own ERP exports; upload Excel reports
  in the Data Centre.
- Duplicate part codes folded into one; ageing chart fixed; feed freshness
  dated by the feed, not the clock; company figures no longer leak the group's.
- Budgets, KPIs and the reward scheme, measured against the right ground.
- People module: staff self-service, check-in at the store.
- "Reading the board" guide; Ask AI can leave something behind when asked;
  OpenRouter with a cap on free models.

## 2026-12-09 – 11: The ESSAY Group

- Schema rebased on a group of companies: five brands, six locations, a
  company switcher and filter, a brand per company.
- Owner's view, a board of insights, daily sales by salesman, HR operations.
- Audit trail: who, what, which company, and from where.
- A real model behind Ask AI, a developer console, and API keys for agents.

## 2026-12-07 – 08: First build (PartsControl)

- The spare-parts supply and sales control platform: forecasting, reorder,
  stock, ageing, fill rate, on SQLite locally and Postgres in production.
- Al Amoudi's colours, logo, currency and country.
- Postgres returns numbers, not strings; bounded connection pool.

## 2026-11-26: Initial commit
