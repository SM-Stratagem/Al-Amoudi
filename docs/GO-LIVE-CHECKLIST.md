# Go-live checklist

Everything needed to put ESSAY Control Center in front of staff. The software
is built; what is left is information, accounts and decisions. Tick items as you go. "Collect" means information to gather; "Do" means a step to
take; "Decide" means a choice to make. Where the app has a sensible default it
is shown, so you only need to act if you want something different.

Live site: https://alamoudi.sm-stratagem.si · Admin console: https://alamoudi.sm-stratagem.si/admin

**Done so far (2 Jan 2027):** the site is live and deploys from GitHub `main`; your
administrator account; `PF_SETUP_TOKEN` removed; Railway backups on; companies,
shops and colours checked. Every feature is built and has its own switch.

---

## What is left, in order

**The three that matter.** Nothing useful happens without them.

- [ ] **1. Staff names and mobile numbers** (section 1). Opens Phase 1 for everybody.
- [ ] **2. Each shop's Wi-Fi: a fixed internet address per shop** (section 3). Makes check-in work.
- [ ] **3. The Wisdom connection, and the data from it** (section 3c). Fills Phases 2 and 3.

**Accounts only the company can open.** Each can wait; the feature stays quiet until then.

- [ ] **4. Email: a Resend or Amazon SES account** (section 4). Without it: no email leaves. Everything else works.
- [ ] **5. WhatsApp and SMS codes: an MSG91 account** (section 5). Without it: no codes or messages by phone. Allow weeks for approvals.
- [ ] **6. Ask AI: a key from an AI provider** (section 7). Without it: Ask AI answers a few set questions only.

**Checks and decisions only you can make.**

- [ ] **7. HR's facts**: start dates, leave balances, papers, public holidays, and your labour adviser's yes to the rules (section 3a).
- [ ] **8. The business rules**, once, with operations and finance (section 8).
- [ ] **9. Budgets**: the sales budget and the running costs (section 8a).
- [ ] **10. Notifications on one real iPhone and one real Android phone** (section 6).
- [ ] **11. One test restore of a backup** (section 9).
- [ ] **12. The training videos**, once real data is in (section 11).

## The three phases, and the switches

**/admin → Features** lists every feature by phase. Each has a switch, and each
phase has "All on" and "All off". Off means off for everybody: the page leaves
the menu, the server refuses it and its reminders stop. Nothing is deleted.
Everything is on today.

| Phase | What is in it | Switch on when |
|---|---|---|
| 1. People and daily work | People (HR), Check-in, My workplace, Tasks and KPIs, Training videos | Staff details and each shop's Wi-Fi are in |
| 2. Sales, customers and stock | Sales, Customers, Credit, Returns, Prices, Stock, Transfers, Parts, Lost sales | Wisdom is connected, or files are uploaded, and one month agrees with the ERP |
| 3. Buying, mailboxes and automation | Ordering, Budgets, Shipments, Suppliers, Sales gaps, Reward scheme, Staff mailboxes, AI analyst, Outside AI agents | The phase 2 figures are trusted |

- [ ] **Do:** before giving staff their sign-ins, switch phases 2 and 3 off, so nobody opens an empty page. Switch each on when it is ready.

**Email has its own switches**, at the bottom of the same page. "Send email" is
the master: off, nothing leaves, people's own mailboxes included.

| Switch | Now | What it does |
|---|---|---|
| Send email | Off | Everything. Needs section 4 first. |
| Daily digest | On, waiting | Each morning, a person's open tasks and unread notifications |
| Orders to suppliers | On, waiting | An "Email the supplier" button on a shipment. Sends parts and quantities, never prices |
| Customer scorecard | Off | Once a month, what each customer bought |
| Staff mailboxes | On, waiting | Each person's own address. While off, arriving mail is kept but not shown |

---

## 1. Accounts and access

- [x] Your administrator account (Suhayl Dastager, Developer role).
- [x] **Do:** delete `PF_SETUP_TOKEN` in Railway → web → Variables.
- [ ] **Collect:** the business owner's full name, username and mobile number.
- [ ] **Collect:** a staff list. For each person:
  - full name
  - username (letters, numbers, dots and dashes, e.g. `ahmed.k`)
  - mobile number (sign-in codes go here)
  - role: Owner, Super owner, Operations, Accounts, HR or Employee
  - which company and which shop(s) they work in (decides what they see)
  - their employee code, if HR keeps one (links their sign-in to check-in and leave)
  - (no need to choose a mailbox address: each person gets one automatically, see section 4)
- [ ] **Decide:** which roles must use two-step codes. Default: Owner only.
- [ ] **Decide:** whether the six roles fit, or you need another, such as Store manager. Team & access → Roles shows what each can do.
- [ ] **Decide:** password and lockout rules. Defaults: at least 10 characters, locked for 15 minutes after 5 wrong tries, signed out after 12 hours.

## 2. Companies, shops and branding

- [x] **Collect / confirm:** each company's legal name and short name.

  | Code | Legal name | Short name |
  |---|---|---|
  | RDS | Road Stars Auto Spare Parts Trading L.L.C. | Road Stars |
  | MZY | Al Mazaya Auto Spare Parts LLC | Al Mazaya |
  | ALA | Al Amoudi Auto Spare Parts LLC | Al Amoudi |
  | MRS | MARS Auto Parts Trading LLC | MARS |

- [x] **Collect / confirm:** each shop's name, area, emirate and map pin. Pin: open Google Maps, long-press the shop, copy the two numbers.

  | Code | Shop | Area | Emirate |
  |---|---|---|---|
  | RDS-01 | Road Stars — Industrial Area | Industrial Area 4 | Sharjah |
  | RDS-BR | Road Stars — Al Saja'a branch | Al Saja'a | Sharjah |
  | MZY-01 | Al Mazaya — Industrial Area | Industrial Area 11 | Sharjah |
  | MZY-BR | Al Mazaya — Al Nahda branch | Al Nahda | Sharjah |
  | ALA-01 | Al Amoudi — Industrial Area | Industrial Area 6 | Sharjah |
  | ALA-BR | Al Amoudi — Industrial Area 10 branch | Industrial Area 10 | Sharjah |
  | MRS-01 | MARS — Industrial Area | Industrial Area 2 | Sharjah |

- [ ] **Collect:** any shop or warehouse missing from that list.
- [ ] **Collect:** the logo as a wide image and as a square mark (PNG or SVG), and the brand colour. Default: ESSAY red.
- [ ] **Decide:** the group name shown in the app. Default: "ESSAY Group (Retail Division)".
- [ ] **Decide:** the working day. Defaults: starts 08:00, late after 10 minutes.

## 3. Shop Wi-Fi and check-in

Staff check in from the shop's own internet connection, so each shop needs a
fixed (static) public IP address.

- [ ] **Collect:** for each shop, the internet provider (e&/Etisalat or du) and the account number.
- [ ] **Do:** ask each provider for a static IP address on each shop's line. This usually has a monthly fee.
- [ ] **Collect:** each shop's static IP address once it is set up.
- [ ] **Decide:** who registers each shop's Wi-Fi. They need the "Register a shop's Wi-Fi" permission and must stand in the shop: People → Store networks.
- [ ] **Decide:** the check-in rule. Settings → People and check-in → "Who may check in, and from where". The choices are:
  - the shop's Wi-Fi only (the default)
  - the shop's Wi-Fi or the phone's location near the shop
  - location only
  - allow everything, but flag it
- [ ] **Decide:** how close counts as "at the shop" when location is used. Default: 200 metres.
- [ ] **Decide:** the leave rules. Defaults:
  - annual leave carried over: up to 15 days
  - sick leave can be booked up to 7 days back
  - the leave year starts on each person's work anniversary

## 3a. HR records (People)

The HR module is ready; it needs the company's own facts. All in **People**.

- [ ] **Collect:** for each employee: start date, job title, shop, who they report to, and their weekly day off and shift start if different from the company's. Enter on the person → Change the record.
- [ ] **Collect:** each person's leave so far: days taken this leave year and days carried in. Enter once as the opening balance (same form).
- [ ] **Collect:** each person's papers with a scan of each: passport, Emirates ID, residence visa, labour card, medical insurance, contract. Enter on the person → Papers. HR is then reminded before any runs out.
- [ ] **Do:** enter the year's public holidays (People → Papers → Public holidays) as each is announced.
- [ ] **Decide:** the company's weekly day off (Settings → People and check-in; default Sunday) and the hours in a normal day (default 8; more counts as overtime).
- [ ] **Decide:** when to switch on "Mark a no-show absent" (Settings). Only once everybody checks in on the app.
- [ ] **Decide:** whether ESSAY should hold salaries. Today it holds none: the monthly report (People → Monthly report → Download for payroll) gives days, leave, lateness and overtime for whoever runs payroll. The end-of-service estimate on a person's record asks for the pay each time and does not keep it.
- [ ] **Set your own HR rules** in Settings → People and check-in: kinds of leave, what uses up the allowance, the papers every employee must have, reminder days, sick pay tiers, job roles and the letters staff can ask for. The defaults follow common UAE practice.
- [ ] **Set the joining and leaving checklists** in Settings → People and check-in. They come filled with common UAE steps.
- [ ] **Confirm with your PRO or labour adviser:** the wording of the printed warning letter, the end-of-service estimate, sick pay tiers (15 days full, 30 half, 45 unpaid), annual leave entitlement and carry-over (default: up to 15 days carried), and the kinds of leave offered (annual, sick, unpaid, emergency, maternity, parental, bereavement, Hajj, study).
- [ ] **Decide:** who may decide leave. Nobody can approve their own, so each company needs two people with HR rights, or the owner as the second.

## 3b. Checking the figures

- [ ] **Do:** until Wisdom is connected, upload sales and stock files in Data Centre → Upload (whole files up to 100,000 rows).
- [ ] **Do:** for one month per shop, enter the net sales total from the ERP's own report in Data Centre → Check the figures, and confirm it agrees with what ESSAY holds.
- [ ] **Decide:** who is told when a shop's figures stop arriving (anyone whose role has "Match items, fix and undo imports").

## 3c. The Wisdom connection

The reader that copies Wisdom into ESSAY is built (`reader/`). It only reads;
it never writes to Wisdom. It has not run against the real Wisdom yet, because
it needs these first. Ask Versatile or your IT person; the questions are
written out in `docs/WISDOM-CONNECT.md` §12 and `docs/DATA-REQUEST.md`.

- [ ] **Collect:** the SQL Server version, its address, and a **read-only** login.
- [ ] **Collect:** the data dictionary: what each table and column is called.
- [ ] **Decide:** which computer at the company runs the reader. It must be on all day and able to reach Wisdom.
- [ ] **Do:** fill in the reader's settings file, run its check, then let it load the history.
- [ ] **Do:** match any shop, company or part code it does not know (Data Centre → Unmatched).
- [ ] **Do:** check one month per shop (section 3b). Only then switch on phases 2 and 3.

## 4. Email and each person's mailbox

Amazon SES works for sending, through its SMTP details. Receiving into staff
mailboxes is built for Resend.

- [ ] **Do (for orders by email):** put each supplier's email on their page (Suppliers → the supplier → Change the contact), and your signature in Settings → Email.

- [ ] **Do:** create a Resend account (resend.com) under the company. Note who owns it and who pays.
- [ ] **Collect:** a Resend API key. Paste it into Settings → Email → Resend API key.
- [ ] **Collect:** the login for wherever your domain's DNS is managed (the company that sold you the domain), or the person who has it.
- [ ] **Decide:** the sender address for system emails, e.g. `noreply@essaygroup.ae`.
- [ ] **Decide:** the mail domain for people's mailboxes. If the main domain already has email, use a subdomain, e.g. `mail.essaygroup.ae`, so the existing email keeps working.
- [ ] **Do:** in Resend → Domains, add the domain, then add the records it shows (sending and the MX record for receiving) at your DNS provider.
- [ ] **Do:** in Resend → Webhooks, add `https://alamoudi.sm-stratagem.si/api/mail/inbound` for the email.received event. Copy the signing secret into Settings → Email → Receiving webhook secret.
- [ ] **Decide:** the sender name (default "ESSAY Control Center"), the reply-to address, and the hour the daily digest goes out (default 07:00).
- Each person's mailbox is **given automatically** (nothing to collect): once the mail domain is saved in Settings → Email, everyone with a sign-in gets `username@<mail domain>`, and every new sign-in gets one the moment it is made (a taken address gets a number: `ahmed2`). Their mailbox is in **Home → Mail**, and only they can read it. To change or switch off an address: Team & access → the person → Mailbox. Changing the mail domain later moves everyone's address to the new one, keeping their mail.
- [ ] **Do:** send a test from /admin → Messages → Email, then switch on Send email in /admin → Features.
- [ ] **Decide:** whether customers get the monthly scorecard (off by default), and on which day of the month.

## 5. WhatsApp and SMS codes (MSG91)

Start these early: the approvals take days to weeks.

- [ ] **Do:** open an MSG91 account (msg91.com) with the company's trade licence for verification.
- [ ] **Collect:** the MSG91 auth key.
- [ ] **Collect:** a phone number for WhatsApp Business that is not already on the WhatsApp app, and finish Meta business verification through MSG91.
- [ ] **Do:** get two WhatsApp templates approved:
  - a **code** template (Authentication type, with a copy-code button), e.g. "Your code is {{1}}."
  - a **message** template (Utility type, one variable) for set-up links and notices.
- [ ] **Do:** register a UAE SMS sender ID (e.g. `ESSAY`) and get two SMS templates approved: one for codes and one for messages. Note the variable name each uses (e.g. `##var1##`).
- [ ] **Do:** fill them in at /admin → Messages → WhatsApp and SMS, choose MSG91, and send a test to your own phone.
- [ ] **Decide:** the order codes are tried. Default: app notification, then WhatsApp, then SMS.

## 6. App notifications

- [ ] **Do:** /admin → Messages → App notifications → Make keys, and fill in a contact (e.g. `mailto:it@essaygroup.ae`).
- [ ] **Do:** on one Android phone and one iPhone, add the site to the home screen (iPhone: iOS 16.4 or later), sign in, and switch on notifications from Your account.

## 7. AI analyst (optional)

- [ ] **Decide:** whether Ask AI should answer on the live site.
- [ ] **Collect:** an API key from the AI provider (default OpenRouter). Settings → AI assistant.
- [ ] **Decide:** a monthly spending cap in USD (default: no cap) and the most answers a day (default 200).

## 8. Business rules to confirm

These have working defaults. Go through them once with the operations and finance managers in Settings.

- [ ] Task due dates by urgency: urgent 1 day, high 3, normal 7, low 14. Automatic tasks from priority lists: off.
- [ ] Service targets by part class: A 98%, B 95%, C 90%, D 85%. Review cycle: 7 days.
- [ ] Which figures each role sees on Today (Settings → Dashboard).
- [ ] Stock, reorder, ageing and data-quality thresholds (Settings groups of the same names).
- [ ] Regions and currencies (defaults: North, Central, East, West, South; AED plus the GCC currencies).

## 8a. Budgets

Typed in on **Ordering → Budgets**. Nothing is filled in for you. If Wisdom turns out to hold these, they can be read from there later.

- [ ] **Collect:** the monthly sales budget for each company (AED; units are optional). One figure can be repeated over several months.
- [ ] **Collect:** the monthly running-cost budget for each company, and anything the group pays for all of them: salaries, staff housing and visas, rent, electricity and water, phones, vehicles and fuel, delivery, marketing, repairs, insurance and licences, bank charges, software.
- [ ] **Decide:** is that list of costs right? Change it in Settings → Reorder and budget → Kinds of running cost.
- [ ] **Decide:** who types in what was spent each month. They need the "Set and change budgets" permission, and they will see the salaries total.

## 9. Hosting and safety

- [x] **Do:** Railway → Postgres → Backups: switch on daily and weekly backups.
- [ ] **Do:** download one backup from /admin → Maintenance and test restoring it into a new database (`scripts/restore-backup.ts`).
- [ ] **Decide:** off-site backup copies (Settings → Security). This needs an S3-compatible bucket: endpoint, bucket name and key.
- [ ] **Decide:** the web address. Keep `alamoudi.sm-stratagem.si`, or use a company one such as `control.essaygroup.ae` (a DNS record plus Railway → Settings → Networking).
- [ ] **Decide:** move the Railway region from US West to Singapore, which is faster from Dubai. Best done before real data is in.
- [ ] **Decide:** who besides you may open /admin, and who staff contact for help.

## 10. Go-live

- [x] /admin → Errors cleared and /admin → Maintenance shows no warnings.
- [ ] Real data loaded and checked against one report (see CHANGELOG.md).
- [ ] Training videos recorded for at least the "Getting started" and "My workplace" sections (below).
- [ ] A pilot at one shop for a week, with feedback collected.
- [ ] Rolled out to the remaining shops.

## 11. Training videos

One short video for every part of the app, recorded once the real data is in.
Each person sees the videos for the pages they can open, at **Home → Training**
in the app (and on the staff phone bar). A video shows "Coming soon" until its
link is added: whoever can change Settings opens the topic and clicks "Add the
link" (a YouTube unlisted, Vimeo or Loom link works). The list below is the
same one the app shows (52 videos).

**Getting started**

- [ ] Signing in and two-step codes: Signing in with your username or phone, the code that comes by app, WhatsApp or SMS, and what to do if you are locked out.
- [ ] The app on your phone, and notifications: Adding the site to your home screen on Android and iPhone, and switching on notifications.
- [ ] Finding anything with search: The search box (Ctrl K): pages, parts, customers, suppliers and people.
- [ ] Your account: Changing your password, the devices you are signed in on, and how you are told about things.

**Home**

- [ ] Reading Today: The figures on Today, what each colour means, and where each one leads.
- [ ] Working on your tasks: Starting, commenting on and completing a task, and finding overdue ones.
- [ ] Giving out tasks: Creating a task, choosing who and when, and setting up recurring tasks.
- [ ] Your mailbox: Reading, replying to, writing and archiving email from your own address.
- [ ] Asking the AI analyst: Asking a question in plain words and reading where its answer came from.

**My workplace**

- [ ] Checking in and out: Checking in at the shop, what happens when you are late, and checking out.
- [ ] Booking leave: Your leave balance, booking annual or sick leave, and seeing what was decided.
- [ ] Asking for papers: Asking HR for a salary certificate, an NOC or another letter.
- [ ] Your KPIs: Your own targets and how the reward scheme measures them.

**Sales**

- [ ] Sales summary: Sales by company, shop and month, and how to compare periods.
- [ ] Trends: What is growing and shrinking, by part, group and customer.
- [ ] Sales by salesman: Each salesman's sales and margin, by shop.
- [ ] Comparing shops and companies: Putting two shops, companies or periods side by side.
- [ ] Customers: The customer list, the relationship and buying views, and one customer's page.
- [ ] Keeping customer accounts: Logging a call or visit, setting a follow-up, and contacts.
- [ ] Credit: Who owes what, overdue balances and credit limits.
- [ ] Expected orders: Customers who usually order by now and have not.
- [ ] Returns: Returns and credit notes, and the parts that come back most.
- [ ] Prices: Price tiers, price history and price rules.
- [ ] Lost sales at the counter: Logging a part a customer asked for that was not there, and reading the list.

**Stock**

- [ ] Where stock is: Finding a part in every shop and the warehouse, and what is low or over.
- [ ] Transfers between shops: Moving stock from one shop to another and receiving it.
- [ ] Minimum shelf: The least each shop keeps of a part, and changing it.
- [ ] Ageing and old stock: How old the stock is and what it is worth.
- [ ] Fill rate: How often a customer gets what they asked for, by shop.
- [ ] Ordering: The reorder suggestions, changing quantities, and sending a purchase order.
- [ ] Approving orders: Reviewing and approving an order before it goes to the supplier.
- [ ] Branch replenishment: What each branch needs from the warehouse.
- [ ] Budgets: Typing in or suggesting a sales budget, seeing whether you are on pace, and keeping running costs such as rent and salaries.
- [ ] Shipments: Adding a shipment, emailing it to the supplier, tracking it and receiving it.
- [ ] The pipeline: Everything ordered and on its way, and when it lands.
- [ ] Parts: Finding a part, its details, prices, stock and history.
- [ ] Fitment: Which vehicles a part fits.
- [ ] Part lists: Making and using lists of parts.
- [ ] Suppliers: Supplier details, lead times and their orders.

**People**

- [ ] The people overview: Headcount, who is in today, and an employee's record: papers, warnings and checklists.
- [ ] Leave and paper requests: Approving or refusing leave and paper requests.
- [ ] Check-ins: Who checked in where and when, and lateness.
- [ ] Registering a shop's Wi-Fi: Standing in the shop and registering its Wi-Fi and position for check-in.
- [ ] The reward scheme: How the KPI tracker is read and what each person earns.

**Administration**

- [ ] Uploading files in the Data Centre: Uploading a sales or stock file, reading the preview, and undoing an upload.
- [ ] Data quality: What the quality checks mean and how to fix what they find.
- [ ] Team & access: Making a sign-in, choosing a role and shops, giving a mailbox, and switching someone off.
- [ ] Settings: Where the company's rules live and how to change one safely.
- [ ] Locations: The companies, shops and their details.
- [ ] Security and the activity log: Who did what and when, and the security settings.
- [ ] Connecting an AI agent: Making an API key for an outside AI assistant, and taking it away.
- [ ] The developer console: Switching features and email on and off, health, backups, messages, email and the error log at /admin.

