# CanteenEase

CanteenEase is a complete college canteen food ordering, token queue management, and sales reporting web application built with **Node.js**, **Express**, **EJS**, and **TypeScript**.

It supports three separate roles with dedicated dashboards:
- **Student**: Register/login (with Student ID card upload, Remember Me, and Forgot Password), browse the menu, manage cart, pay online or offline (cash at counter), receive a D-Mart/KFC-style queue pickup token, track order preparation live, and leave optional 1–5 star reviews.
- **Canteen Owner**: View today's income and live queue tokens (Green = Paid, Yellow = Offline/Cash), update order progress (`Paid` / `Preparing` / `Ready` / `Collected`) in one click, add/edit/remove food items, adjust prices and stock, and view Daily, Weekly, Monthly, and Online vs Offline reports.
- **Admin**: Manage canteen owners (add/remove), review or manage student accounts, and open/pause the student website.

---

## Default Login Information

- **Admin Login** (`/admin/login.php` — select **Admin** tab):
  - **Email**: `harshita@gmail.com`
  - **Password**: `harshita@1`
- **Owner Login**: Log in as Admin first, go to **Add Owner** (`/admin/add_owner.php`), create an owner account, and then log in on the **Owner** tab at `/admin/login.php`.
- **Student Login**: Register a new student account on `/register.php` and log in on `/login.php`.

> **Note:** By default, orders, users, and reviews are stored in server memory while the app is running. Restarting the server resets data to the clean starting state (10 menu items + default Admin account).

---

## Option A — Download & Run Locally on Your Computer (Windows / Mac)

### 1. Download the Project
- **From AI Studio**: Click the **Download / Export project** option in AI Studio to download the project ZIP file, then unzip/extract it to a folder on your computer (for example, `CanteenEase`).
- **Or from GitHub**: Clone or download the repository as a ZIP and extract it.

### 2. Install Node.js
- Download and install **Node.js (v20 LTS or newer)** from [https://nodejs.org](https://nodejs.org).
- Verify installation by opening a terminal (Command Prompt / PowerShell on Windows, or Terminal on Mac):
  ```bash
  node -v
  npm -v
  ```

### 3. Install Dependencies & Start the Website
Open your terminal inside the extracted `CanteenEase` folder and run:

```bash
# 1. (Optional) Create your environment file from .env.example
cp .env.example .env

# 2. Install all required packages
npm install

# 3. Build the TypeScript server code
npm run build

# 4. Start the website
npm start
```

> **Windows Command Prompt tip**: Use `copy .env.example .env` instead of `cp .env.example .env`.
> For development with auto-reload on code changes, you can also run `npm run dev`.

### 4. Open in Your Browser
Visit:
```
http://localhost:3000
```

---

## Option B — Run It Live Online as a Public Website

### Method 1: Publish Directly from AI Studio
Use the **Publish** button in AI Studio to deploy and share a live public URL without setting up any external servers.

### Method 2: Deploy Without `.ai.studio` (Render, Railway, Fly.io, or Custom Domain)
1. Upload your project folder to a **GitHub** repository (or connect your synced GitHub repo).
2. Create a new **Web Service** on **Render** ([https://render.com](https://render.com)) or **Railway** ([https://railway.app](https://railway.app)).
   - On Render, a `render.yaml` blueprint is already included! Set the service name to **`canteenease`** to get a public URL like **`https://canteenease.onrender.com`** (or connect your own custom domain like `canteenease.com` under **Settings → Custom Domains**).
3. Manual settings (if not using `render.yaml`):
   - **Name**: `canteenease`
   - **Runtime**: Node.js (v20+)
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm start`
   - **Environment Variables**:
     - `PORT` (automatically provided by Render/Railway, or set `3000`)
     - `SESSION_SECRET` (auto-generated on Render, or set a long random string)
     - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` *(optional — only needed if using live Razorpay checkout keys)*
4. Deploy the service and open your generated `https://canteenease.onrender.com` URL in any browser.