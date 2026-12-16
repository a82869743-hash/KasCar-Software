# Garage Management System — New Client Setup

A fresh copy of the software with **no data**: no customers, job cards, invoices or staff.
Colour theme: **copper, charcoal and white**.

## What's in the box
| File | What it is |
|---|---|
| `GarageGMS_frontend.zip` | The website (upload to `public_html`) |
| `GarageGMS_backend.zip` | The server (Node.js app) |
| `GarageGMS_database.sql` | Empty database: all 75 tables, the 3 user roles, a list of car makes/models, and one admin login |
| `GarageGMS_source.zip` | Full source code, used to rebrand and rebuild |

To make these files again after a change, run `bash scripts/pack.sh` in the source folder. It builds the website and writes all four files to `deployment/`.

## First login
- Username: **admin**
- Password: **56jBHu7I**

Change it right after the first login. Passwords must be at least 6 characters. After 10 wrong passwords, that login is blocked for 15 minutes from that device.

Every login role needs its permissions set in Super Admin → Roles. A role with no permissions row gets no access. On the Staff screen, pick the **Login role** for each login; if you leave it, it is guessed from the job title (accountant, cashier, advisor, technician, otherwise **staff**, which starts with job cards, customers and leads only). "Edit Job Cards" controls changing a job's details and services and deleting it; without it (cashier by default) the job card is view-only, but payments, invoices and delivery still work.

## Step 1: Database (cPanel → MySQL Databases)
1. Create a new database and a user, then give the user ALL PRIVILEGES on it.
2. In phpMyAdmin, select the new **empty** database, then Import → `GarageGMS_database.sql`.

## Step 2: Backend (cPanel → Setup Node.js App)
1. Extract `GarageGMS_backend.zip` into the app folder.
2. Rename `.env.example` to `.env` and fill in:
   - DB_USER, DB_PASS, DB_NAME (from Step 1)
   - JWT_SECRET: long random text (at least 16 characters, 32+ is better), different for every client. The backend will not start with a short one.
   - BASE_URL
   - Keep `NODE_ENV=production`.
   - CORS_ORIGINS: leave empty when the app and `/api` are on the same domain. Only if the app is opened from another domain, list it here (comma-separated, e.g. `https://app.example.com`).
3. Click **Run NPM Install**, then **Restart**.
4. Put the client's logo at `uploads/logo.png`. It is used on invoices and job cards.

## Step 3: Frontend
Extract `GarageGMS_frontend.zip` into `public_html`. It includes `.htaccess`, and calls the API at `/api` on the same domain, the same way Swish is set up.

## Optional: WhatsApp agent (your own number, Baileys)
Sends job card messages (car received, ready, completed), service and maintenance
reminders, AI replies and campaigns from the garage's own WhatsApp number.

It must run all the time, so it needs a VPS or any server with Node 20+ and PM2.
Shared cPanel Node apps go to sleep, which breaks the WhatsApp link.

1. Pick a long random secret. Put it in `backend/.env` as `AUTOMATION_SECRET=...` and restart the backend.
2. On the server, in the project folder:
   ```
   cd whatsapp-agent
   cp .env.example .env      # same AUTOMATION_SECRET; add GROQ_API_KEY when you have it
   npm install --omit=dev
   pm2 start ecosystem.config.cjs && pm2 save
   ```
   The agent reads the database settings from `backend/.env` and creates its own tables.
3. Open **WhatsApp** in the CRM → Connection → **Connect**, and scan the QR code with the
   garage phone (WhatsApp → Linked devices). Keep that phone online.
4. Check the messages under **Job card messages**, and fill in **AI & business info**
   (the price sheet is the only place the AI takes prices from).

Without `GROQ_API_KEY`: job card messages and reminders still go out, replies use simple
keyword rules, and campaigns are scheduled but wait for the key.

Keep `whatsapp-agent/auth_state/` private and backed up: whoever has it controls the number.

How the agent behaves like a person (from `baileys-antiban`): it reads a customer's message just
before answering it (unanswered chats stay unread on the phone so staff notice them), shows "typing…"
at a human typing speed with short pauses (slower late at night), keeps one fixed device identity
for the linked number, and can use a fixed proxy (`WA_PROXY_URLS`, optional) with automatic failover.
Campaign messages get different wording and a different look for each person.
To stay safe from bans, campaigns are spread over at least 7 working days (max 10 a day).
Start with a few customers who know the garage.

## Step 4: Staff attendance, payroll and expenses
**The attendance link needs HTTPS.** Phones only give camera and location access on `https://` sites, so turn on SSL (cPanel → SSL/TLS Status → AutoSSL) before staff use it.

1. **Studio location:** first type the studio address in Super Admin → Business Profile (it is shown on the staff link and on the Attendance page). Then go to Attendance → Location & rules **on a phone standing inside the studio** and press **Use my current location**, then **Save settings**. Do not rely on a map search for the address: it can be off by more than 50 m. The allowed distance is **50 m**, and the face must match at least **60%** (you can set 30–70%; 60–70% is a good range, higher is stricter). Set the default shift times and weekly off, and add holidays.
2. **Staff PINs:** Attendance → Staff & shifts → **Make PIN** for each person. The PIN is shown once and can be sent on WhatsApp. Set each person's own shift here if it differs.
3. **Share the link:** the **Staff link** box at the top of the Attendance page (it is `https://your-domain/attend`, with **Copy** and **WhatsApp** buttons). Staff log in with mobile number and PIN, register their face once, and you approve the face under **Requests**.
3a. **Job cards on the staff link:** the same link has a **Job cards** tab. Staff see the open job cards (car, work to do, what the customer said; no prices and no customer mobile), do the pre / post inspection with photos and videos, and press **Start work** and **Work done** once the checks for that step are complete. Billing, delivery, WhatsApp reports and skipping checks stay at the counter. Choose what they can do under Location & rules → **Staff link: job cards** (all open job cards or only the ones given to them, inspections on / off, Start work / Work done on / off), and turn job cards off for one person under Staff & shifts → **Job cards**. A checklist ticked on the staff link shows that person's name on the report.
4. **Checking in:** staff must be within the allowed distance, show their face and blink. If a check fails, they can send it to you for approval; it appears under **Requests**.
5. **Payroll:** set each person's pay under Payroll → Salary structure and check the Rules (default: one day = monthly salary ÷ days in the month, weekly offs paid, 3 late marks = half-day cut, overtime off). Each month: Monthly payroll → pick the month → **Run**, check the figures, **Lock**, then pay. Payments go into the cash ledger, and advances are cut automatically.
6. **Expenses, vendors and books:** day-to-day spending goes on the Expenses page (rent and other monthly bills under **Monthly bills**). Supplier bills and payments go under Vendors. Cash Ledger has separate Cash and UPI & Bank books; set the opening balances there once.

Attendance selfies are saved in `backend/private/attendance` and only admins can open them. Keep this folder when you move or back up the server.

## Step 4b: Vehicle checks, stock and wash prices
The phone camera (photos, walk-around video, barcode scan) also needs HTTPS.

1. **Vehicle inspection & checks:** every new job card has this box, in four steps:
   - **Pre-inspection (vehicle receiving)**, before work starts: vehicle number, make & model, odometer and fuel (from the job card), the 360° photos (front, back, left, right) and walk-around video, then each item ticked **OK / Issue / N/A**: scratches and dents, paint damage or repaint, bumpers and panels, windshield, windows and lights, alloys and tyres, interior, electrical functions, belongings, keys. Every item has **Photo** and **Video** buttons for as many files as needed. The belongings list is saved here too.
   - **Job opening checklist**, before work starts, and **job closing checklist**, before **Ready**.
   - **Post-inspection (before delivery)**, before **Delivered** or the bill: the 4 after-service photos (shown next to the arrival photos), then each item ticked: body panels, no new scratches or dents, paint and colour match, PPF edges and bubbles, ceramic coating finish, exterior and interior cleaning, glass, lights and mirrors, electrical functions, tyres and alloys, belongings and keys returned. Mark items that do not apply (no PPF, say) as **N/A**. An **Issue** at the post-inspection needs a note. Every belonging must be ticked as handed back.
   Job cards opened before this update are never blocked.
2. **Reports for the customer, sent on WhatsApp automatically:** the pre-inspection report goes out as soon as the pre-inspection is marked done, with the 4 photos (and video) in and the belongings saved. The post-inspection report goes out when the post-inspection is done and the after-service photos are in. Each report shows the ticks, notes, photos and videos, and the customer approves it on the page (**Approve report** / **Give final approval**). It can also be printed or saved as a PDF. At the counter, press **Customer approved in person** instead. Each report is sent once; press **Send again** to resend it, or **Open report** to see what the customer sees. If the customer's approval matters before the bill, turn on **Customer's final approval is required**. Change the message wording on the WhatsApp page (**{report_link}** is the report link). Without the WhatsApp agent nothing is sent automatically, but the reports still work: open one and share the link.
3. **Change the lists and rules:** Super Admin → **Vehicle Checklists**. Turn each rule on or off, choose whether the video and the after-service photos are required, and edit the items in each list. Quick (wash) job cards skip the checks unless you turn that on. Installs still using the first arrival / handover lists are switched to the new pre- and post-inspection lists on start-up; lists you already changed are kept.
4. **Skipping:** an admin can press **Skip checks for this job** and must give a reason. The reason is saved on the job.
5. **Customer:** the tracking link shows the arrival photos, video, damage found, the belongings list and links to both inspection reports, and the customer can press **This list is correct**.
6. **Wash and detailing prices:** Super Admin → **Wash & Detailing Prices**. Give each package a price for hatchback, sedan, SUV and luxury cars. The quick job card fills in the price for the car size picked.
7. **Stock:** Parts Inventory → **Stock in** for goods received (supplier, bill number, price, paid now or on credit; credit bills appear under Vendors). **Scan** reads a barcode or QR code with the phone camera, or with a USB scanner. Every change in stock is listed under **Stock history**, including the parts used on each job.
8. **Low-stock alert:** Parts Inventory → **Alerts**. Enter the WhatsApp number and turn it on. Parts at or below their minimum are sent once a day after 9:30 am and also show on the dashboard.

## Step 4c: Leads and offers
1. **Leads:** every enquiry (walk-in, phone call, WhatsApp, Instagram, Google…) goes on the Leads page with a next follow-up date. **To follow up** lists who to call, late ones first, and the dashboard shows today's list. After each call, press **Note a call / message**, write what they said and pick the next date. From an enquiry you can **Book a visit** (it goes into Advance Bookings), **Make job card** (the form is filled in) or **Mark lost** with the reason. Enquiries from the WhatsApp assistant appear here by themselves.
2. **Converted:** when a job card is opened for an enquiry's mobile number, the enquiry is marked converted on its own. The **Report** tab shows enquiries, conversions and lost reasons by source and by staff.
3. **Daily reminder:** Leads → **Daily reminder**. Enter the WhatsApp number and turn it on; the day's follow-up list is sent after 9:30 am.
4. **Offers:** Offers → **New offer**. % or ₹ off, on the whole bill, labour, parts or chosen services, with dates, a minimum bill and use limits. On a job card, pick the offer (or type its code) under the totals and press **Apply offer**: it becomes the line discount, so GST is worked out on the discounted price. The **Usage report** tab shows how often each offer was used and the discount given.
5. **Campaigns:** the share button on an offer makes a WhatsApp campaign with the offer text. In a new campaign you can also add an offer to the message, and send it to **Open enquiries**.
6. **Who can see it:** Super Admin → Roles has a new **Leads & Enquiries** permission. Making and changing offers needs **Access System Settings**.

## Step 4d: Exports
Exports (needs **Access Performance Reports**) now also has **Expenses**, **Payroll & Advances**, **Vendors**, **Stock Movements** and **Leads & Offers**, each as an Excel file. Each card also needs that module's own permission (for example Payroll), so a user only sees the exports for the pages they can open. Salaries appear in the staff attendance export only for users with Payroll access. Amounts are numbers in Excel, so they can be added up.

## Step 4e: Bills and payments rules
1. **One bill per job:** a job has only one bill: an estimate, a non-GST invoice or a GST invoice. Making a different kind of bill asks **Replace it?** first, and only roles with **Delete Invoices** can replace one. A GST invoice once issued is never replaced by another kind; making it again updates the same invoice number.
2. **Stock:** parts are taken from stock once per job, however many times the bill is made again.
3. **No overpayment:** a payment larger than what is still due is refused with the amount due.
4. **Wrong payment:** Payments → **Cancel** on the payment (needs **Delete Invoices**), with a reason. It is taken off the bill, the cash book and the staff ledger, and kept in a cancelled list.
5. **Billed jobs are locked:** once a job has a bill, only roles with **Delete Invoices** can change its lines or details. The bill updates by itself and each change is saved in the job's edit log. Parts removed from a billed job, or a deleted job, go back into stock (restoring the job takes them again).
6. **Line limits:** GST % can only be 0, 5, 12, 18 or 28; discount 0 to 100%; prices can't be negative.
7. **IGST:** set your **State code** in Super Admin. A customer whose state code (or GSTIN) is from another state gets IGST on the printed bill instead of CGST + SGST.
8. **Staff logins:** on the Staff page, **Login role** chooses what the login can do. Leaving it as is keeps the current role; changing the job title no longer changes the login.
9. **Reminders on cPanel:** cPanel sleeps the app when no one uses it. Service reminders due in the last 7 days, and the daily stock and enquiry messages, are sent as soon as anyone opens the software.
10. **Staying signed in:** a login lasts 3 hours from the last use. While someone keeps working it renews by itself, up to 12 hours after signing in. 5 minutes before an idle sign-out a warning shows; clicking anywhere keeps them in.
11. **Backups:** once a day the software saves a full database backup in `backend/backups` (the last 14 are kept). These stay on the same server, so also download one each week (Exports → **SQL backup**) and turn on cPanel's own backups (cPanel → Backup or JetBackup) if your host offers them. To restore: `node restore_backup.js <file> --yes` in the backend folder.
12. **Photo and video size (saves server disk):** photos are shrunk on the phone to 1280 px before upload (about 150 KB each). Videos recorded in the app are 720p at about 5 MB a minute. A video file can be up to 25 MB (the server refuses over 30 MB), so a 1–2 minute walk-around is fine; for a longer clip from the gallery, record a shorter one. If uploads fail on your host with "too big", ask the host to allow uploads of at least 32 MB (Apache `LimitRequestBody`, ModSecurity's request body limit, or nginx `client_max_body_size 32m`).
13. **Old videos are deleted automatically:** videos (walk-around and inspection videos) are deleted **60 days** after the car is delivered or billed. Photos, checklists, notes and the inspection reports are kept; the job card shows "Video removed after delivery" where a video was, and the customer's links show the photos only. Change the number of days under Super Admin → Vehicle Checklists → **Delete videos after the car leaves** (0 = keep videos for ever). The check runs every hour while the software is running. Download any video you need to keep (for a dispute, say) before the 60 days are up.

## Step 4f: Cars & Earnings and the accountant login
1. **Cars & Earnings** (Finance menu, needs **Access Performance Reports**) shows, for today, yesterday, this week, this month, last month or any dates you pick:
   - cars received and cars delivered, bills made, billed, collected (cash, UPI, card, bank transfer) and what is still due on those bills;
   - the same split by type of work: Wash, Detailing, PPF, Ceramic / coating, Denting & painting, Mechanical & service;
   - for a range, the money collected each day; and the list of every car, with its bill, what was paid in the period and what is still due.
   **Excel** downloads all of it (5 sheets) and **Print** prints the page. The money follows the same rules as Accounts → Turnover, so the two always agree.
2. **How a car's type of work is found:** from each service line. A wash or detailing package from Super Admin → Wash & Detailing Prices uses its package type. Otherwise the name decides: PPF, paint protection → PPF; ceramic, graphene, coating → coating; detailing, polish, wax, interior → detailing; wash, foam, vacuum → wash; dent, paint, scratch → denting; service, oil, brake, battery, tyre, AC → mechanical. Lines that say nothing (a part, a wiper blade) follow the job's type. A job with two types of work (wash + polish) counts as a car under both, and its money is split by the price of each line. A job with no services yet shows as **Other / not set**. Name your services and packages clearly and the report sorts itself.
3. **Accountant login:** a new role **accountant** is added by itself. On the Staff page give the person a login and pick **accountant** as the Login role (a job title with "Accountant" or "Accounts" picks it by itself). The accountant opens straight onto Cars & Earnings and only sees the money pages: Cars & Earnings, Daily Report, Accounts, Cash Ledger, Payments, Client Billing, Expenses, Vendors and Exports. They can record payments, expenses and vendor bills, and open a job's printed view from the car list, but they cannot create, change or bill job cards, or change customers, staff, stock or settings. You can narrow what they see in Super Admin → Roles (for example, take away Expenses); the job card lock stays.
4. The cashier role is unchanged.

## Step 4g: Approval before billing, and logins with roles
1. **Approval before any bill:** when a car's post-inspection is done, the Super Admin, a **manager** or the **accountant** opens Finance → **Invoice Approvals** (or the job card), looks at the checklist and photos (**View checklist & photos**), and presses **Approve for invoicing**, or **Send back** with a note saying what to fix. Until it is approved, no GST bill, non-GST bill, estimate bill or estimate-jobs bill can be made for that job. If the post-inspection is changed after approval, the approval is removed and the car waits again. Every approval and send-back is saved in the job's edit log. People who can approve get a notification for each car waiting.
2. Turn this on or off in Super Admin → Checklists → **Approval before any bill**. Who may approve is the **Approve Cars for Invoicing** tick in Super Admin → Roles (on for admin, manager and accountant).
3. **Logins with roles:** yes, as many logins as you need. On the Staff page give a person a login and pick the **Login role**: admin, **manager** (new: runs the workshop and approves cars; no system settings, payroll or deleting bills), service_advisor, cashier, accountant, technician. Super Admin → Roles lets you change what each role can do, or add a new role with its own ticks. Workshop staff who only need attendance and job cards use the staff link (mobile + PIN), not an office login. Give it **Access Performance Reports** in Super Admin → Roles if the cashier should also see Cars & Earnings and the Daily Report.

## Step 5: Your details, prices and printed terms (no rebuild needed)
Everything here is typed into the app as admin. It shows on printed job cards, estimates and invoices, the sidebar, the login page and WhatsApp / SMS messages as soon as you save. Open pages pick it up after a refresh.

1. **Garage details:** Super Admin → **Business Profile & Settings** → *Company Details*. Name, GSTIN, phone, second phone, email, address, city, state and state code.
2. **Bank and UPI:** the *Bank & UPI* box. Bank name, account number, IFSC and UPI ID. The UPI ID makes the "Scan to pay" QR on invoices. Leave a box empty to leave it off.
3. **Logo:** the *Logo* box. PNG, JPG or WEBP under 2 MB; it is saved as soon as you pick it.
4. **Printed terms:** the *Printed Terms & Footer* box. One term per line for job cards / estimates and for invoices. Write `{name}` for the garage name and `{city}` for the city. Empty a box to print no terms. The footer line replaces the "address | phones | email" line at the bottom of job cards.
5. Press **Save Live Overrides**.
6. **Service and parts prices:** Super Admin → **Service Catalog** → **Import price list**. Copy the rows from Excel or Google Sheets and paste them, or choose a CSV file. Columns: Name, Price, Type (labour / part), Category, GST %, HSN. Only Name and Price are needed. With a heading row the columns can be in any order. Press **Check** to see what will be added or changed, then **Save**. Names already in the list get the new price. Nothing is deleted.
7. **Wash and detailing prices:** Super Admin → **Wash & Detailing Prices** → **Import price list**, the same way. Columns: Name, Hatch, Sedan, SUV, Luxury, Type (wash / detailing / coating / interior / other), Includes, Minutes.

The SMS sender ID and SMS wording are set under **Settings → SMS** (they must match what the DLT portal approved). The starting values, used until something is saved in the app, are in `frontend/src/config/brand.ts` and `backend/src/config/brand.js`; there is no need to edit them.

## Changing the colours
- Main theme: `frontend/tailwind.config.js`. The `copper` scale at the top is the brand colour (main shade `600: '#A85631'`), and `primary` holds the same value.
- The orange and blue-family classes are mapped to copper with one line each (`blue: copper`). To use another colour, change the `copper` scale values.
- Sidebar background: `.bg-gradient-sidebar` in `frontend/src/index.css`.

## Number prefixes
- Job cards: `GMS-J…`
- Staff: `GMS-STF…`
- Parts: `GMS-PRT…`
- Bookings: `GMS-BK…`

To change them, search the backend for `'GMS-`.
