# Garage Management System — New Client Setup

A fresh copy of the software with **no data**: no customers, job cards, invoices or staff.
Colour theme: **black, orange and white**.

## What's in the box
| File | What it is |
|---|---|
| `GarageGMS_frontend.zip` | The website (upload to `public_html`) |
| `GarageGMS_backend.zip` | The server (Node.js app) |
| `GarageGMS_database.sql` | Empty database: all 53 tables, the 3 user roles, a list of car makes/models, and one admin login |
| `GarageGMS_source.zip` | Full source code, used to rebrand and rebuild |

## First login
- Username: **admin**
- Password: **56jBHu7I**

Change it right after the first login.

## Step 1: Database (cPanel → MySQL Databases)
1. Create a new database and a user, then give the user ALL PRIVILEGES on it.
2. In phpMyAdmin, select the new **empty** database, then Import → `GarageGMS_database.sql`.

## Step 2: Backend (cPanel → Setup Node.js App)
1. Extract `GarageGMS_backend.zip` into the app folder.
2. Rename `.env.example` to `.env` and fill in:
   - DB_USER, DB_PASS, DB_NAME (from Step 1)
   - JWT_SECRET: any long random text, different for every client
   - BASE_URL
3. Click **Run NPM Install**, then **Restart**.
4. Put the client's logo at `uploads/logo.png`. It is used on invoices and job cards.

## Step 3: Frontend
Extract `GarageGMS_frontend.zip` into `public_html`. It includes `.htaccess`, and calls the API at `/api` on the same domain, the same way Swish is set up.

## Step 4: Rebrand (name, address, bank details)
1. Edit **two files** with the client's details:
   - `frontend/src/config/brand.ts`
   - `backend/src/config/brand.js`

   These hold: name, city, address, phones, email, GSTIN, bank account, IFSC, bank name, UPI ID and SMS sender ID.
2. Rebuild the frontend: `cd frontend`, then `npm install`, then `npm run build`. Upload the new `dist` folder.
3. Re-upload the `backend/src` folder and restart the app.

The name, address, phone and GSTIN can also be changed later from the app's **Settings** page, which overrides brand.ts on printed documents. Sidebar, login page, WhatsApp/SMS text and bank details come from the brand files.

## Changing the colours
- Main theme: `frontend/tailwind.config.js`, under "Primary Orange System".
- The blue-family classes are mapped to orange with one line each (`blue: colors.orange`). To use another colour, change `colors.orange` to `colors.red`, `colors.emerald`, etc.
- Sidebar background: `.bg-gradient-sidebar` in `frontend/src/index.css`.

## Number prefixes
- Job cards: `GMS-J…`
- Staff: `GMS-STF…`
- Parts: `GMS-PRT…`
- Bookings: `GMS-BK…`

To change them, search the backend for `'GMS-`.
