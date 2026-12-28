# MANUAL-STEPS.md — things only the owner can do

Each item says **what**, **where**, and **when**. Tick it off when it is done.
This repository is public: never put account usernames, passwords, keys, server IP addresses
or customer data in this file.

---

# Hosting, domains and renewals

Checked 2026-11-21 against the TMDHosting client area, the cPanel account and public DNS.

## 1. What is being paid for

| What                                              | Where                             | Cost                    | Paid until                                   |
| ------------------------------------------------- | --------------------------------- | ----------------------- | -------------------------------------------- |
| `fonology.co.uk` domain registration              | **GoDaddy** (Nominet tag GODADDY) | registrar's .co.uk rate | **28 Jan 2029**                              |
| Business Package V1 — Linux shared cPanel hosting | TMDHosting                        | $428.40 per 36 months   | **19 Jul 2029** (invoice raised 29 Jun 2029) |
| VPS running the shop                              | netcup                            | monthly                 | ongoing — the only live recurring cost       |

- The TMD account holds **one** product and nothing else: no separate domain, SSL, SiteLock,
  backup or privacy add-on. The "unlimited email, free SSL" extras are features of that one plan,
  not separate billable items. There is no three-year bundle of services to unpick.
- History: bought 19 Jul 2020, renewed Jul 2023 ($286.20), renewed Jul 2026 ($428.40), triennial.
- **No payment method is stored at TMD**, so nothing auto-charges — and nothing will chase him either.
- The domain is **not** at TMD. Registered 28 Jan 2020, runs to 28 Jan 2029.

## 2. What the TMD account is actually used for

Five things, all of them email or DNS. **None of them is the website.**

| Used                                  | What it does                                                                                                                                                                                     | Breaks if TMD goes                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| **DNS for `fonology.co.uk`**          | Nameservers are `ns1/ns2.uk22.tmd.cloud`. The whole zone is edited in TMD's cPanel Zone Editor — the A records for the shop, `api.`, `s3.`, `product-images.web.`, plus MX, SPF, DKIM and DMARC. | Everything. Site and mail both stop. |
| **Mailbox `info@fonology.co.uk`**     | The business inbox. ~629 MB of mail in it.                                                                                                                                                       | The business inbox.                  |
| **Forwarder `orders@fonology.co.uk`** | Forwards to the shop Gmail. Brevo sends all customer email as this address.                                                                                                                      | Order emails to the shop.            |
| **Webmail**                           | `fonology.co.uk/webmail` redirects to the TMD host's webmail (`next.config.mjs`).                                                                                                                | Staff webmail.                       |
| **IMAP / POP mail server**            | The VPS forwards ports 993/995 to `mail.fonology.co.uk` on the TMD host (CLAUDE.md §8).                                                                                                          | Mail apps.                           |

## 3. What is on the account and is **not** used

| Not used                  | Detail                                                                                                                                                          |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The web hosting itself    | The shop runs on the netcup VPS. This account served 161 MB of bandwidth and sits at 0% CPU.                                                                    |
| Old WordPress site        | Files in `public_html` plus database `fonology_wp426` (100 MB). Superseded by the new site.                                                                     |
| `rts.fonology.co.uk`      | Subdomain + database `fonology_rts` (14 MB). Returns 404 — nothing is served.                                                                                   |
| `van.fonology.co.uk`      | Subdomain. Returns 404 — nothing is served.                                                                                                                     |
| `thesupervan.co.uk`       | Files + database (14.5 MB) sit here, but the live site is served from GoDaddy, not this account. Separate business. Domain expires **29 Mar 2027**.             |
| `fonologywholesale.co.uk` | **Domain is no longer registered.** The addon domain here is an empty shell.                                                                                    |
| `ruffntuff.co.uk`         | **Domain is no longer registered**, so no mail can reach it — yet two mailboxes still hold ~450 MB, and `accounts@` is 203% over its 100 MB quota. Dead weight. |
| Everything else in cPanel | Softaculous, SitePad, WordPress tools, Node.js, Redis, Memcached, cron, Git, 2 FTP accounts, the host's SSL. None in use.                                       |

Total disk in use is 3.97 GB and ~77,000 files, nearly all of it old sites and dead mailboxes.

## 4. The decision for 2029

What the business genuinely needs from TMD is **DNS hosting, one mailbox and one forwarder**.
Nothing else. That does not need a $428 shared-hosting plan.

Replacements, for comparison:

- **DNS** — free at Cloudflare, or free at GoDaddy where the domain already lives.
- **Mailbox** — Google Workspace is about £6 a month for one user; Zoho Mail is cheaper or free.
- So roughly **£0–£80 a year** instead of about **£110 a year** for the TMD plan, and a far simpler setup.

Be straight about the work: moving means migrating ~629 MB of mail, re-pointing the nameservers,
rebuilding the zone (including the Brevo SPF/DKIM/DMARC records, which took effort to get right),
and changing the `/webmail` redirect in `next.config.mjs`. It is a half-day job, not a click.

**Nothing is due until 2029, so there is no rush.** Decide in **May 2029**: if mail and DNS have
moved by then, let TMD lapse on 19 Jul 2029. If not, renew.

## 5. Open items

- [ ] **Confirm who controls the GoDaddy account.** This is the single point of failure for the
      whole business — if `fonology.co.uk` lapses, the shop site and all email die.
- [ ] **Calendar reminders:** Dec 2028 (domain, due 28 Jan 2029), May 2029 (TMD, due 19 Jul 2029),
      Jan 2027 (`thesupervan.co.uk`, due 29 Mar 2027). No provider will chase him.
- [ ] **Decide on the dead domains** `fonologywholesale.co.uk` and `ruffntuff.co.uk`. If the names
      are wanted, re-register them now before someone else does. If not, delete the addon domains
      and the two `ruffntuff` mailboxes to clear ~450 MB.
- [ ] **Owner's call: tidy the cPanel account** — remove the old WordPress site, the `rts` and `van`
      subdomains and their databases. Take a backup first. Not urgent; it costs nothing to leave.

---

# Find us page (added 2026-11-28)

The new `/find-us` page and the footer read every shop's name, address, phone and hours from the
database, so these two are the owner's to do:

- [x] **Erskine's opening hours** — done 2026-12-01 in Admin → Settings (Fonology Erskine):
      Mon–Fri 09:00–19:00, Sat 10:00–17:00, Sun 10:00–17:00. Live on Find us and in the footer.
- [ ] **The footer's "Google Maps" social link still points at one old pin**
      (`maps.app.goo.gl/3zTDwDq4e5vFVcy99`), which is neither of the two shop pins now used on
      Find us. Decide whether to drop that link or repoint it; it is one line in
      `apps/web/src/lib/site.ts`. _When:_ next time the footer is touched.

---

# Two Done jobs with a £0 quote (added 2026-12-04)

Both jobs are already **Done** and must stay Done and stay **Unpaid** — only the quote changes.
There is no screen for this: a job in Done cannot be moved back, and there is no quote-edit
endpoint, so it is a by-hand `UPDATE` on the live database by the operator.

- [x] **Done 2026-12-05.** `F02-JOB-041226002` → £60, `F02-JOB-041226001` → £75.
      Both rows printed before and after; status and payment status untouched (041226001 was already
      **collected**, not Done, and had a £0 revised quote; 041226002 was Done with no quote at all).
      _Where:_ the live Postgres container (find it by the `fonology` database, CLAUDE.md §1).
      _When:_ any time; print each row before and after and check `payment_status` is untouched.

```sql
-- print first, then update, inside one transaction
select reference, quoted_price, revised_quote, status, payment_status
  from jobs where reference in ('F02-JOB-041226001','F02-JOB-041226002');

update jobs set revised_quote = 7500 where reference = 'F02-JOB-041226001';
update jobs set revised_quote = 6000 where reference = 'F02-JOB-041226002';
```

- [ ] **Updated print agent on both till PCs, Thornliebank and Erskine** (needed for the "CARD MACHINES" section, live since 23 Dec 2026, and the new "ONLINE ORDERS NOT SHIPPED" line on the printed End Day summary). Build with `pnpm --filter @fonology/print-agent build`, copy `dist` and `install` over. Until then the line is simply missing; nothing breaks. Needed when: after this change is deployed.

# Client priority changes (added 2026-12-23)

- [ ] **Name one product whose supplier did not come through from the Masterlist.**
      _Where:_ ask the client. _When:_ before the supplier check starts.
- [ ] **Tick Promotions and Returns for the staff who need them.**
      _Where:_ Admin → Staff → edit the person (an admin account, not their own). _When:_ now; needs no release.
- [ ] **Updated print agent on both till PCs** (card machine section on the printed End Day summary).
      _Where:_ each shop's till PC, same steps as the item above. _When:_ after the release; one visit covers both updates.

# Client changes 28 Dec (added 2026-12-28)

- [ ] **Updated print agent on both till PCs** for the new End of Day layout. The same visit covers the two
      print agent items above, so do it once, after release 1.
      _Where:_ each shop's till PC. _When:_ after release 1 is live. Until then the old layout prints.
- [ ] **Print one Stock Take page and scan a few of its barcodes with the shop scanner.**
      _Where:_ the shop's A4 printer. _When:_ after release 1 is live.
- [ ] **Link the repair prices to products, one device at a time.**
      _Where:_ Admin → Device Models. _When:_ after release 2. The product's selling price must be the full repair price, fitting included.
