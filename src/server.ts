import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import express, { type NextFunction, type Request, type Response } from 'express';
import session from 'express-session';
import multer from 'multer';
import { FileSessionStore } from './data/fileSessionStore.js';
import {
  DATA_DIR,
  admins,
  categories,
  foodItems,
  getCategoryName,
  getLiveQueueGroups,
  getNextAdminId,
  getNextFoodId,
  getNextOrderDetailId,
  getNextOrderId,
  getNextQueueToken,
  getNextReviewId,
  getNextUserId,
  getNowServingToken,
  getQueueAheadCount,
  orderDetails,
  orders,
  recalculateFoodRating,
  reviews,
  saveDatabase,
  siteSettings,
  users,
  type AdminRole,
  type FoodItem,
  type OrderStatus,
} from './data/store.js';
import { validateAndHashIdCard, verifyRegisteredIdCard } from './utils/idCardAuth.js';

declare module 'express-session' {
  interface Cookie {
    partitioned?: boolean;
  }
  interface SessionData {
    userId?: number;
    userName?: string;
    studentIdNumber?: string;
    idCardPhoto?: string;
    idCardHash?: string;
    idCardDimensions?: string;
    studentSessionId?: string;
    loginTime?: string;
    lastActivityAt?: string;
    sessionExpiresAt?: string;
    rememberMe?: boolean;
    sessionVerifyToken?: string;
    loginToken?: string;
    forgotPasswordToken?: string;
    registerToken?: string;
    cartToken?: string;
    checkoutToken?: string;
    reviewToken?: string;
    cart?: Record<string, number>;
    lastOrderId?: number;
    adminId?: number;
    adminName?: string;
    adminRole?: AdminRole;
    adminCsrf?: string;
  }
}

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = process.cwd();
const FOOD_IMAGES_DIR = path.join(ROOT_DIR, 'public', 'assets', 'images', 'food');
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const sessionStore = new FileSessionStore(DATA_DIR);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype && file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Please upload a valid image file (PNG, JPG, WEBP, or GIF).'));
    }
  },
});

app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(ROOT_DIR, 'views'));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use('/assets', express.static(path.join(ROOT_DIR, 'public', 'assets')));

app.use(
  session({
    store: sessionStore,
    secret: SESSION_SECRET,
    proxy: true,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  })
);

app.use((req: Request, _res: Response, next: NextFunction) => {
  const protoHeader = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const isHttps = req.secure || protoHeader === 'https';
  if (isHttps) {
    req.session.cookie.sameSite = 'none';
    req.session.cookie.secure = true;
    req.session.cookie.partitioned = true;
  } else {
    req.session.cookie.sameSite = 'lax';
    req.session.cookie.secure = false;
    req.session.cookie.partitioned = false;
  }
  next();
});

function generateToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function istDateString(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function istTimestampString(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

function getLast7DaysDates(): string[] {
  const dates: string[] = [];
  const now = new Date();
  for (let i = 0; i < 7; i++) {
    const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
    dates.push(istDateString(d));
  }
  return dates;
}

function resolveFoodImage(food: FoodItem): string {
  if (food.image) {
    if (food.image.startsWith('data:image/')) {
      return food.image;
    }
    const base = path.basename(food.image);
    const imgPath = path.resolve(FOOD_IMAGES_DIR, base);
    if (
      imgPath.startsWith(FOOD_IMAGES_DIR + path.sep) &&
      fs.existsSync(imgPath) &&
      fs.statSync(imgPath).isFile()
    ) {
      return `/assets/images/food/${base}`;
    }
  }
  const slug = food.food_name.toLowerCase().replace(/ /g, '-');
  for (const ext of ['jpeg', 'jpg', 'png', 'webp']) {
    const candidate = `${slug}.${ext}`;
    const imgPath = path.resolve(FOOD_IMAGES_DIR, candidate);
    if (
      imgPath.startsWith(FOOD_IMAGES_DIR + path.sep) &&
      fs.existsSync(imgPath) &&
      fs.statSync(imgPath).isFile()
    ) {
      return `/assets/images/food/${candidate}`;
    }
  }
  return '';
}

function getCartCount(req: Request): number {
  const cart = req.session.cart || {};
  return Object.values(cart).reduce((sum, qty) => sum + (Number(qty) || 0), 0);
}

function getCartTotal(req: Request): number {
  const cart = req.session.cart || {};
  let total = 0;
  for (const [foodIdStr, qty] of Object.entries(cart)) {
    const food = foodItems.find((f) => f.food_id === Number(foodIdStr));
    if (food && food.is_available === 1 && food.stock_count > 0) {
      total += food.price * Math.min(qty, food.stock_count);
    }
  }
  return total;
}

function fileToDataUri(file?: Express.Multer.File): string {
  if (!file || !file.buffer || !file.mimetype.startsWith('image/')) return '';
  return `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
}

app.use((req: Request, res: Response, next: NextFunction) => {
  // Invalidate deleted or deactivated student session immediately
  const activeStudent = req.session.userId
    ? users.find((u) => u.user_id === req.session.userId && u.active)
    : undefined;
  if (req.session.userId && !activeStudent) {
    delete req.session.userId;
    delete req.session.userName;
    delete req.session.studentIdNumber;
    delete req.session.idCardPhoto;
    delete req.session.idCardHash;
    delete req.session.idCardDimensions;
    delete req.session.studentSessionId;
    delete req.session.loginTime;
    delete req.session.lastActivityAt;
    delete req.session.sessionExpiresAt;
    delete req.session.rememberMe;
    delete req.session.cart;
  } else if (activeStudent && req.session.userId) {
    if (!req.session.studentSessionId) {
      req.session.studentSessionId =
        activeStudent.last_session_id || 'CE-SESS-' + crypto.randomBytes(6).toString('hex').toUpperCase();
    }
    if (!req.session.loginTime) {
      req.session.loginTime = activeStudent.last_login_at || istTimestampString();
    }
    req.session.lastActivityAt = istTimestampString();
    if (!req.session.idCardHash) {
      req.session.idCardHash = activeStudent.id_card_hash;
    }
    if (!req.session.idCardPhoto) {
      req.session.idCardPhoto = activeStudent.id_card_photo;
    }
  }
  // Invalidate removed owner session immediately if removed by admin
  if (req.session.adminId && !admins.some((a) => a.admin_id === req.session.adminId)) {
    delete req.session.adminId;
    delete req.session.adminName;
    delete req.session.adminRole;
  }

  const cardHash = req.session.idCardHash || activeStudent?.id_card_hash || '';
  res.locals.studentUser = req.session.userId
    ? {
        id: req.session.userId,
        name: req.session.userName || 'Guest',
        studentIdNumber: req.session.studentIdNumber || '',
        idCardPhoto: req.session.idCardPhoto || '',
        idCardHashPrefix: cardHash ? `${cardHash.slice(0, 8)}...${cardHash.slice(-6)}` : '',
        idCardDimensions: req.session.idCardDimensions || activeStudent?.id_card_dimensions || '',
        sessionId: req.session.studentSessionId || '',
        loginTime: req.session.loginTime || '',
        lastActivityAt: req.session.lastActivityAt || '',
        sessionExpiresAt: req.session.sessionExpiresAt || '',
        rememberMe: Boolean(req.session.rememberMe),
      }
    : null;
  if (req.session.adminId && !req.session.adminCsrf) {
    req.session.adminCsrf = generateToken();
  }
  res.locals.adminUser = req.session.adminId
    ? {
        id: req.session.adminId,
        name: req.session.adminName || 'Owner',
        role: req.session.adminRole || 'owner',
      }
    : null;
  res.locals.adminCsrf = req.session.adminCsrf || '';
  res.locals.cartCount = getCartCount(req);
  res.locals.cartTotal = getCartTotal(req);
  res.locals.studentWebsiteOpen = siteSettings.studentWebsiteOpen;
  res.locals.activePage = '';
  res.locals.pageTitle = 'CanteenEase';
  next();
});

function requireStudentWebsiteOpen(req: Request, res: Response, next: NextFunction): void {
  // Allow Admins/Owners to still view menu if authenticated as staff
  if (!siteSettings.studentWebsiteOpen && !req.session.adminId) {
    res.status(503).render('maintenance', {
      pageTitle: 'Student Portal Paused - CanteenEase',
      message: siteSettings.maintenanceMessage,
    });
    return;
  }
  next();
}

function requireStudentLogin(req: Request, res: Response, next: NextFunction): void {
  if (!req.session.userId) {
    res.redirect('/login.php');
    return;
  }
  next();
}

function requireAuthenticatedMenuAccess(req: Request, res: Response, next: NextFunction): void {
  if (!req.session.userId && !req.session.adminId) {
    res.redirect('/login.php');
    return;
  }
  next();
}

function requireAdminLogin(req: Request, res: Response, next: NextFunction): void {
  if (!req.session.adminId) {
    res.redirect('/admin/login.php');
    return;
  }
  if (!req.session.adminCsrf) {
    req.session.adminCsrf = generateToken();
  }
  next();
}

function requireOwnerOnly(req: Request, res: Response, next: NextFunction): void {
  if (!req.session.adminId) {
    res.redirect('/admin/login.php');
    return;
  }
  if (!req.session.adminCsrf) {
    req.session.adminCsrf = generateToken();
  }
  if (req.session.adminRole !== 'owner') {
    res.status(403).send('Owner account required for kitchen, menu, and sales operations.');
    return;
  }
  next();
}

function requireSuperAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.session.adminId) {
    res.redirect('/admin/login.php');
    return;
  }
  if (!req.session.adminCsrf) {
    req.session.adminCsrf = generateToken();
  }
  if (req.session.adminRole !== 'admin') {
    res.status(403).send('Admin privileges required for this action.');
    return;
  }
  next();
}

// ==========================================
// STUDENT ROUTES
// ==========================================

app.get(['/', '/index.php'], (req: Request, res: Response) => {
  if (!req.session.cartToken) {
    req.session.cartToken = generateToken();
  }

  let totalOrders = 0;
  let activeOrders = 0;
  let pickupToken = 'Q-101';
  let pickupStatus = 'Ready for Pickup';
  let hasActiveOrder = false;

  const activeStatuses = new Set<OrderStatus>([
    'Pending',
    'Accepted',
    'Preparing',
    'Ready for Pickup',
  ]);

  if (req.session.userId) {
    const studentOrders = orders.filter((o) => o.user_id === req.session.userId);
    totalOrders = studentOrders.length;

    const studentActive = studentOrders.filter((o) => activeStatuses.has(o.status));
    activeOrders = studentActive.length;

    if (studentActive.length > 0) {
      const latest = [...studentActive].sort((a, b) => b.order_id - a.order_id)[0];
      pickupToken = latest.pickup_token;
      pickupStatus = latest.status;
      hasActiveOrder = true;
    }
  }

  const isLoggedInStudent = Boolean(req.session.userId);
  const isNewUser = isLoggedInStudent && totalOrders === 0;
  const recommendedFoods = isLoggedInStudent
    ? foodItems
        .filter((f) => f.is_recommended && f.is_available === 1 && f.stock_count > 0)
        .map((f) => ({
          ...f,
          category_name: getCategoryName(f.category_id),
          resolvedImage: resolveFoodImage(f),
          inCartQty: (req.session.cart || {})[String(f.food_id)] || 0,
        }))
    : [];

  res.render('index', {
    pageTitle: 'CanteenEase – Smart College Canteen',
    activePage: 'home',
    totalOrders,
    activeOrders,
    cartItems: getCartCount(req),
    pickupToken,
    pickupStatus,
    hasActiveOrder,
    nowServingToken: getNowServingToken(),
    isNewUser,
    recommendedFoods,
    cartToken: req.session.cartToken,
  });
});

// MENU IS VISIBLE ONLY AFTER LOGIN (STUDENTS, OWNERS, ADMINS)
app.get(['/menu', '/menu.php'], requireStudentWebsiteOpen, requireAuthenticatedMenuAccess, (req: Request, res: Response) => {
  if (!req.session.cartToken) {
    req.session.cartToken = generateToken();
  }

  const search = String(req.query.search || '').trim();
  const category = Number(req.query.category || 0);
  const cart = req.session.cart || {};

  const sortedCategories = [...categories].sort((a, b) =>
    a.category_name.localeCompare(b.category_name)
  );

  const searchLower = search.toLowerCase();
  const filteredFoods = foodItems
    .filter((f) => {
      if (!searchLower) return true;
      return (
        f.food_name.toLowerCase().includes(searchLower) ||
        f.description.toLowerCase().includes(searchLower)
      );
    })
    .filter((f) => (category > 0 ? f.category_id === category : true))
    .map((f) => ({
      ...f,
      category_name: getCategoryName(f.category_id),
      resolvedImage: resolveFoodImage(f),
      inCartQty: cart[String(f.food_id)] || 0,
      isOutOfStock: f.is_available === 0 || f.stock_count <= 0,
    }));

  const userOrderCount = orders.filter((o) => o.user_id === req.session.userId).length;
  const isNewUser = userOrderCount === 0;
  const recommendedFoods = filteredFoods.filter((f) => f.is_recommended && !f.isOutOfStock);

  res.render('menu', {
    pageTitle: 'Food Menu - CanteenEase',
    activePage: 'menu',
    categories: sortedCategories,
    search,
    category,
    foods: filteredFoods,
    isNewUser,
    recommendedFoods,
    cartToken: req.session.cartToken,
  });
});

// SEPARATE STUDENT REVIEW PAGE (OPTIONAL 1-5 STAR RATING, NO FAKE REVIEWS)
app.get(['/reviews', '/reviews.php'], requireStudentWebsiteOpen, requireStudentLogin, (req: Request, res: Response) => {
  if (!req.session.reviewToken) {
    req.session.reviewToken = generateToken();
  }

  const selectedFoodId = Number(req.query.food_id || 0);
  const enrichedReviews = [...reviews]
    .sort((a, b) => b.review_id - a.review_id)
    .map((r) => {
      const food = foodItems.find((f) => f.food_id === r.food_id);
      return {
        ...r,
        food_name: food?.food_name || 'Canteen Item',
      };
    });

  res.render('reviews', {
    pageTitle: 'Student Reviews - CanteenEase',
    activePage: 'reviews',
    foods: foodItems,
    selectedFoodId,
    reviewsList: enrichedReviews,
    reviewToken: req.session.reviewToken,
    reviewSuccess: String(req.query.review_success || ''),
    reviewError: String(req.query.review_error || ''),
  });
});

app.post(['/reviews', '/reviews.php'], requireStudentWebsiteOpen, requireStudentLogin, (req: Request, res: Response) => {
  const token = String(req.body.csrf_token || '');
  if (!req.session.reviewToken || !safeEqual(req.session.reviewToken, token)) {
    res.redirect('/reviews.php?review_error=' + encodeURIComponent('Invalid request. Please refresh.'));
    return;
  }

  const foodId = Number(req.body.food_id || 0);
  const rating = Number(req.body.rating || 0);
  const comment = String(req.body.comment || '').trim().slice(0, 300);

  const food = foodItems.find((f) => f.food_id === foodId);
  if (!food || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    res.redirect(
      '/reviews.php?review_error=' + encodeURIComponent('Please select a food item and choose 1 to 5 stars.')
    );
    return;
  }

  reviews.push({
    review_id: getNextReviewId(),
    food_id: foodId,
    user_id: req.session.userId!,
    user_name: req.session.userName || 'Student',
    rating,
    comment,
    created_at: istTimestampString(),
  });

  recalculateFoodRating(foodId);
  saveDatabase();

  res.redirect(
    '/reviews.php?review_success=' +
      encodeURIComponent(`Thank you! Submitted ${rating}-star review for ${food.food_name}.`)
  );
});

app.get(['/login', '/login.php'], requireStudentWebsiteOpen, (req: Request, res: Response) => {
  if (req.session.userId) {
    res.redirect('/student_session.php');
    return;
  }
  if (!req.session.loginToken) {
    req.session.loginToken = generateToken();
  }
  res.render('login', {
    pageTitle: 'Student Login - CanteenEase',
    activePage: 'login',
    error: '',
    csrfToken: req.session.loginToken,
  });
});

app.post(
  ['/login', '/login.php'],
  requireStudentWebsiteOpen,
  (req: Request, res: Response, next: NextFunction) => {
    upload.single('id_card_photo')(req, res, (err) => {
      if (err) {
        if (!req.session.loginToken) {
          req.session.loginToken = generateToken();
        }
        res.render('login', {
          pageTitle: 'Student Login - CanteenEase',
          activePage: 'login',
          error: err instanceof Error ? err.message : 'Invalid ID card image.',
          csrfToken: req.session.loginToken,
        });
        return;
      }
      next();
    });
  },
  async (req: Request, res: Response) => {
    if (req.session.userId) {
      res.redirect('/student_session.php');
      return;
    }
    if (!req.session.loginToken) {
      req.session.loginToken = generateToken();
    }

    const token = String(req.body.csrf_token || '');
    const identifier = String(req.body.email || '').trim();
    const password = String(req.body.password || '');
    const rememberMe = Boolean(req.body.remember_me);

    let error = '';

    if (!safeEqual(req.session.loginToken, token)) {
      error = 'Invalid request. Please try again.';
    } else if (!identifier || !password) {
      error = 'Please enter your email (or Student ID) and password.';
    } else if (!req.file || !req.file.buffer) {
      error = 'Please upload your registered Student ID card picture to authenticate.';
    } else {
      const user = users.find(
        (u) =>
          u.email.toLowerCase() === identifier.toLowerCase() ||
          u.student_id_number.toLowerCase() === identifier.toLowerCase()
      );
      if (user && !user.active) {
        error = 'Your student account has been deactivated by the Admin.';
      } else if (user && (await bcrypt.compare(password, user.password))) {
        const idCheck = verifyRegisteredIdCard(req.file.buffer, user.id_card_hash);
        if (!idCheck.ok) {
          error = idCheck.error;
        } else {
          const ttlMs = rememberMe ? 30 * 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
          const nowTs = istTimestampString();
          const generatedSessionId = 'CE-SESS-' + crypto.randomBytes(6).toString('hex').toUpperCase();

          req.session.userId = user.user_id;
          req.session.userName = user.full_name;
          req.session.studentIdNumber = user.student_id_number;
          req.session.idCardPhoto = user.id_card_photo;
          req.session.idCardHash = user.id_card_hash;
          req.session.idCardDimensions = user.id_card_dimensions || '';
          req.session.studentSessionId = generatedSessionId;
          req.session.loginTime = nowTs;
          req.session.lastActivityAt = nowTs;
          req.session.sessionExpiresAt = istTimestampString(new Date(Date.now() + ttlMs));
          req.session.rememberMe = rememberMe;
          req.session.cookie.maxAge = ttlMs;

          user.last_session_id = generatedSessionId;
          user.last_login_at = nowTs;
          saveDatabase();

          delete req.session.loginToken;
          req.session.save(() => {
            res.redirect('/student_session.php');
          });
          return;
        }
      } else {
        error = 'Invalid credentials. Please check your email/Student ID and password.';
      }
    }

    res.render('login', {
      pageTitle: 'Student Login - CanteenEase',
      activePage: 'login',
      error,
      csrfToken: req.session.loginToken,
    });
  }
);

app.get(['/forgot_password', '/forgot_password.php'], requireStudentWebsiteOpen, (req: Request, res: Response) => {
  if (req.session.userId) {
    res.redirect('/menu.php');
    return;
  }
  if (!req.session.forgotPasswordToken) {
    req.session.forgotPasswordToken = generateToken();
  }
  res.render('forgot_password', {
    pageTitle: 'Forgot Password - CanteenEase',
    activePage: 'login',
    error: '',
    success: '',
    csrfToken: req.session.forgotPasswordToken,
  });
});

app.post(
  ['/forgot_password', '/forgot_password.php'],
  requireStudentWebsiteOpen,
  async (req: Request, res: Response) => {
    if (req.session.userId) {
      res.redirect('/menu.php');
      return;
    }
    if (!req.session.forgotPasswordToken) {
      req.session.forgotPasswordToken = generateToken();
    }

    const token = String(req.body.csrf_token || '');
    const email = String(req.body.email || '').trim();
    const studentIdNumber = String(req.body.student_id_number || '').trim();
    const newPassword = String(req.body.new_password || '');
    const confirmPassword = String(req.body.confirm_password || '');

    let error = '';
    let success = '';

    if (!safeEqual(req.session.forgotPasswordToken, token)) {
      error = 'Invalid request. Please try again.';
    } else if (!email || !studentIdNumber || !newPassword || !confirmPassword) {
      error = 'Please fill in all required fields.';
    } else if (newPassword.length < 6) {
      error = 'New password must contain at least 6 characters.';
    } else if (newPassword !== confirmPassword) {
      error = 'Passwords do not match.';
    } else {
      const user = users.find(
        (u) =>
          u.email.toLowerCase() === email.toLowerCase() &&
          u.student_id_number.toLowerCase() === studentIdNumber.toLowerCase()
      );
      if (!user) {
        error = 'No student account matched both that Email Address and College Student ID.';
      } else if (!user.active) {
        error = 'Your student account has been deactivated by the Admin.';
      } else {
        user.password = await bcrypt.hash(newPassword, 10);
        saveDatabase();
        req.session.forgotPasswordToken = generateToken();
        success = 'Password updated successfully! You can now log in with your new password.';
      }
    }

    res.render('forgot_password', {
      pageTitle: 'Forgot Password - CanteenEase',
      activePage: 'login',
      error,
      success,
      csrfToken: req.session.forgotPasswordToken,
    });
  }
);

app.get(['/register', '/register.php'], requireStudentWebsiteOpen, (req: Request, res: Response) => {
  if (!req.session.registerToken) {
    req.session.registerToken = generateToken();
  }
  res.render('register', {
    pageTitle: 'Student Registration - CanteenEase',
    activePage: 'register',
    error: '',
    success: '',
    csrfToken: req.session.registerToken,
  });
});

app.post(
  ['/register', '/register.php'],
  requireStudentWebsiteOpen,
  (req: Request, res: Response, next: NextFunction) => {
    upload.single('id_card_photo')(req, res, (err) => {
      if (err) {
        if (!req.session.registerToken) {
          req.session.registerToken = generateToken();
        }
        res.render('register', {
          pageTitle: 'Student Registration - CanteenEase',
          activePage: 'register',
          error: err instanceof Error ? err.message : 'Invalid ID card image.',
          success: '',
          csrfToken: req.session.registerToken,
        });
        return;
      }
      next();
    });
  },
  async (req: Request, res: Response) => {
    if (!req.session.registerToken) {
      req.session.registerToken = generateToken();
    }

    const name = String(req.body.full_name || '').trim();
    const studentIdNumber = String(req.body.student_id_number || '').trim();
    const email = String(req.body.email || '').trim();
    const phone = String(req.body.phone || '').trim();
    const password = String(req.body.password || '');
    const confirm = String(req.body.confirm_password || '');
    const token = String(req.body.csrf_token || '');

    let error = '';
    let success = '';

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!safeEqual(req.session.registerToken, token)) {
      error = 'Invalid request. Please try again.';
    } else if (!name || !studentIdNumber || !email || !password) {
      error = 'Please fill all required fields including your College Student ID.';
    } else if (!emailRegex.test(email)) {
      error = 'Please enter a valid email address.';
    } else if (password.length < 6) {
      error = 'Password must contain at least 6 characters.';
    } else if (password !== confirm) {
      error = 'Passwords do not match.';
    } else if (users.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
      error = 'Email already registered.';
    } else if (
      users.some((u) => u.student_id_number.toLowerCase() === studentIdNumber.toLowerCase())
    ) {
      error = 'Student ID number is already registered.';
    } else {
      const idValidation = validateAndHashIdCard(req.file?.buffer);
      if (!idValidation.ok) {
        error = idValidation.error;
      } else if (users.some((u) => u.id_card_hash === idValidation.hash)) {
        error =
          'This ID card image is already registered to another student account. Please use your own unique Student ID card photo.';
      } else {
        const hashedPassword = await bcrypt.hash(password, 10);
        users.push({
          user_id: getNextUserId(),
          full_name: name,
          student_id_number: studentIdNumber,
          email,
          phone,
          id_card_photo: idValidation.dataUri,
          id_card_hash: idValidation.hash,
          id_card_dimensions: `${idValidation.width}x${idValidation.height}`,
          password: hashedPassword,
          active: true,
          created_at: istTimestampString(),
        });
        saveDatabase();
        success =
          'Student record saved and your ID card image is locked to your account! You can now log in using this exact ID card image.';
      }
    }

    res.render('register', {
      pageTitle: 'Student Registration - CanteenEase',
      activePage: 'register',
      error,
      success,
      csrfToken: req.session.registerToken,
    });
  }
);

app.get(
  ['/student_session', '/student_session.php', '/profile', '/profile.php', '/session', '/session.php'],
  requireStudentWebsiteOpen,
  requireStudentLogin,
  (req: Request, res: Response) => {
    const user = users.find((u) => u.user_id === req.session.userId);
    if (!user) {
      res.redirect('/logout.php');
      return;
    }
    if (!req.session.sessionVerifyToken) {
      req.session.sessionVerifyToken = generateToken();
    }
    const studentOrdersCount = orders.filter((o) => o.user_id === user.user_id).length;

    res.render('student_session', {
      pageTitle: 'My Record & Session - CanteenEase',
      activePage: 'session',
      studentRecord: user,
      ordersCount: studentOrdersCount,
      verifyToken: req.session.sessionVerifyToken,
      verifySuccess: String(req.query.verify_success || ''),
      verifyError: String(req.query.verify_error || ''),
    });
  }
);

app.post(
  ['/student_session/verify_image', '/student_session/verify_image.php'],
  requireStudentWebsiteOpen,
  requireStudentLogin,
  (req: Request, res: Response, next: NextFunction) => {
    upload.single('verify_id_photo')(req, res, (err) => {
      if (err) {
        res.redirect(
          '/student_session.php?verify_error=' +
            encodeURIComponent(err instanceof Error ? err.message : 'Invalid image file.')
        );
        return;
      }
      next();
    });
  },
  (req: Request, res: Response) => {
    const token = String(req.body.csrf_token || '');
    if (!req.session.sessionVerifyToken || !safeEqual(req.session.sessionVerifyToken, token)) {
      res.redirect('/student_session.php?verify_error=' + encodeURIComponent('Invalid request. Please try again.'));
      return;
    }
    const user = users.find((u) => u.user_id === req.session.userId);
    if (!user) {
      res.redirect('/logout.php');
      return;
    }
    const check = verifyRegisteredIdCard(req.file?.buffer, user.id_card_hash);
    if (!check.ok) {
      res.redirect('/student_session.php?verify_error=' + encodeURIComponent(check.error));
      return;
    }
    res.redirect(
      '/student_session.php?verify_success=' +
        encodeURIComponent('Image authenticated! This photo matches your registered Student ID card.')
    );
  }
);

app.post('/api/session/keepalive', (req: Request, res: Response) => {
  const originHeader = String(req.headers.origin || '');
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  const hasCustomHeader = req.headers['x-requested-with'] === 'fetch';
  let originAllowed = hasCustomHeader;
  if (originHeader && expectedHost) {
    try {
      originAllowed = new URL(originHeader).host === expectedHost;
    } catch {
      originAllowed = false;
    }
  }
  if (!originAllowed) {
    res.status(403).json({ ok: false, message: 'Forbidden origin' });
    return;
  }
  if (!req.session.userId) {
    res.status(401).json({ ok: false, message: 'Session not active' });
    return;
  }
  const ttlMs = req.session.rememberMe ? 30 * 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
  req.session.cookie.maxAge = ttlMs;
  req.session.lastActivityAt = istTimestampString();
  req.session.sessionExpiresAt = istTimestampString(new Date(Date.now() + ttlMs));
  req.session.save(() => {
    res.json({
      ok: true,
      sessionId: req.session.studentSessionId,
      lastActivityAt: req.session.lastActivityAt,
      sessionExpiresAt: req.session.sessionExpiresAt,
    });
  });
});

app.get(['/logout', '/logout.php'], (req: Request, res: Response) => {
  delete req.session.userId;
  delete req.session.userName;
  delete req.session.studentIdNumber;
  delete req.session.idCardPhoto;
  delete req.session.idCardHash;
  delete req.session.idCardDimensions;
  delete req.session.studentSessionId;
  delete req.session.loginTime;
  delete req.session.lastActivityAt;
  delete req.session.sessionExpiresAt;
  delete req.session.rememberMe;
  delete req.session.cart;
  req.session.save(() => {
    res.redirect('/login.php');
  });
});

app.get(['/cart', '/cart.php'], requireStudentWebsiteOpen, requireStudentLogin, (req: Request, res: Response) => {
  if (!req.session.cartToken) {
    req.session.cartToken = generateToken();
  }
  const cart = req.session.cart || {};
  const items: Array<FoodItem & { quantity: number; subtotal: number }> = [];
  let total = 0;

  for (const [foodIdStr, quantity] of Object.entries(cart)) {
    const foodId = Number(foodIdStr);
    const food = foodItems.find(
      (f) => f.food_id === foodId && f.is_available === 1 && f.stock_count > 0
    );
    if (food && quantity > 0) {
      const clampedQty = Math.min(quantity, food.stock_count);
      cart[foodIdStr] = clampedQty;
      const subtotal = food.price * clampedQty;
      total += subtotal;
      items.push({ ...food, quantity: clampedQty, subtotal });
    } else {
      delete cart[foodIdStr];
    }
  }

  res.render('cart', {
    pageTitle: 'Shopping Cart - CanteenEase',
    activePage: 'cart',
    items,
    total,
    cartToken: req.session.cartToken,
  });
});

app.post(['/cart_action.php', '/api/cart'], requireStudentWebsiteOpen, (req: Request, res: Response) => {
  if (!req.session.userId) {
    res.status(401).json({
      success: false,
      message: 'Please log in as a student first.',
    });
    return;
  }

  const token = String(req.body.csrf_token || '');
  if (!req.session.cartToken || !safeEqual(req.session.cartToken, token)) {
    res.status(403).json({
      success: false,
      message: 'Invalid request. Refresh the page.',
    });
    return;
  }

  if (!req.session.cart) {
    req.session.cart = {};
  }

  const action = String(req.body.action || '');
  const foodId = Number(req.body.food_id || 0);
  const quantity = Number(req.body.quantity || 1);
  const key = String(foodId);

  if (action === 'add') {
    const food = foodItems.find(
      (f) => f.food_id === foodId && f.is_available === 1 && f.stock_count > 0
    );
    if (!food) {
      res.json({
        success: false,
        message: 'Sorry, this item is currently out of stock.',
      });
      return;
    }
    const current = req.session.cart[key] || 0;
    if (current >= food.stock_count || current >= 20) {
      res.json({
        success: false,
        message: `Only ${food.stock_count} ${food.food_name} available in stock.`,
        itemQty: current,
      });
      return;
    }
    req.session.cart[key] = current + 1;
  } else if (action === 'decrement') {
    const current = req.session.cart[key] || 0;
    if (current <= 1) {
      delete req.session.cart[key];
    } else {
      req.session.cart[key] = current - 1;
    }
  } else if (action === 'update') {
    const food = foodItems.find((f) => f.food_id === foodId);
    if (req.session.cart[key] !== undefined || (food && quantity > 0)) {
      if (quantity <= 0 || !food || food.is_available === 0 || food.stock_count <= 0) {
        delete req.session.cart[key];
      } else {
        req.session.cart[key] = Math.min(20, food.stock_count, quantity);
      }
    }
  } else if (action === 'remove') {
    delete req.session.cart[key];
  } else if (action === 'clear') {
    req.session.cart = {};
  } else {
    res.status(400).json({
      success: false,
      message: 'Invalid action.',
    });
    return;
  }

  req.session.save(() => {
    res.json({
      success: true,
      count: getCartCount(req),
      total: getCartTotal(req),
      itemQty: req.session.cart?.[key] || 0,
      message: 'Cart updated successfully!',
    });
  });
});

app.get(['/checkout', '/checkout.php'], requireStudentWebsiteOpen, requireStudentLogin, (req: Request, res: Response) => {
  const cart = req.session.cart || {};
  if (Object.keys(cart).length === 0) {
    res.redirect('/cart.php');
    return;
  }

  if (!req.session.checkoutToken) {
    req.session.checkoutToken = generateToken();
  }

  let error = '';
  const items: Array<FoodItem & { quantity: number; subtotal: number }> = [];
  let total = 0;

  for (const [foodIdStr, quantity] of Object.entries(cart)) {
    const foodId = Number(foodIdStr);
    const food = foodItems.find(
      (f) => f.food_id === foodId && f.is_available === 1 && f.stock_count >= quantity
    );
    if (!food) {
      error = 'An item in your cart is out of stock or exceeds available quantity. Return to your cart.';
      continue;
    }
    const subtotal = food.price * quantity;
    total += subtotal;
    items.push({ ...food, quantity, subtotal });
  }

  res.render('checkout', {
    pageTitle: 'Checkout - CanteenEase',
    activePage: 'cart',
    error,
    items,
    total,
    csrfToken: req.session.checkoutToken,
  });
});

app.post(['/checkout', '/checkout.php'], requireStudentWebsiteOpen, requireStudentLogin, (req: Request, res: Response) => {
  const cart = req.session.cart || {};
  if (Object.keys(cart).length === 0) {
    res.redirect('/cart.php');
    return;
  }

  if (!req.session.checkoutToken) {
    // Prevent duplicate order if browser refreshed/resubmitted after checkout succeeded
    if (req.session.lastOrderId) {
      res.redirect('/order-success.php');
      return;
    }
    req.session.checkoutToken = generateToken();
  }

  let error = '';
  const items: Array<FoodItem & { quantity: number; subtotal: number }> = [];
  let total = 0;

  for (const [foodIdStr, quantity] of Object.entries(cart)) {
    const foodId = Number(foodIdStr);
    const food = foodItems.find(
      (f) => f.food_id === foodId && f.is_available === 1 && f.stock_count >= quantity
    );
    if (!food || quantity < 1 || quantity > 20) {
      error = 'An item in your cart is out of stock or unavailable. Please update your cart.';
      continue;
    }
    const subtotal = food.price * quantity;
    total += subtotal;
    items.push({ ...food, quantity, subtotal });
  }

  const paymentMethod = String(req.body.payment_method || 'Cash');
  const onlineMode = String(req.body.online_mode || 'UPI').trim();
  const onlineRef = String(req.body.online_reference || '').trim();
  const token = String(req.body.csrf_token || '');

  if (!error) {
    if (!safeEqual(req.session.checkoutToken, token)) {
      if (req.session.lastOrderId) {
        res.redirect('/order-success.php');
        return;
      }
      error = 'Invalid request. Please refresh.';
    } else if (paymentMethod !== 'Cash' && paymentMethod !== 'Online') {
      error = 'Please choose Offline (Cash) or Online Payment.';
    } else if (paymentMethod === 'Online' && !onlineRef) {
      error = 'Please enter your UPI ID or last 4 digits of your card to confirm online payment.';
    } else {
      const { queueNumber, pickupToken } = getNextQueueToken();
      const orderId = getNextOrderId();
      const createdAt = istTimestampString();
      const isOnline = paymentMethod === 'Online';
      const paymentRef = isOnline
        ? `${onlineMode.toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
        : null;

      for (const item of items) {
        const storeItem = foodItems.find((f) => f.food_id === item.food_id);
        if (storeItem) {
          storeItem.stock_count = Math.max(0, storeItem.stock_count - item.quantity);
          if (storeItem.stock_count === 0) {
            storeItem.is_available = 0;
          }
        }
      }

      orders.push({
        order_id: orderId,
        user_id: req.session.userId!,
        pickup_token: pickupToken,
        queue_number: queueNumber,
        total_amount: Number(total.toFixed(2)),
        status: 'Pending',
        payment_method: isOnline ? 'Online' : 'Cash',
        payment_status: isOnline ? 'Paid' : 'Unpaid',
        payment_reference: paymentRef,
        razorpay_order_id: null,
        razorpay_payment_id: paymentRef,
        paid_at: isOnline ? createdAt : null,
        created_at: createdAt,
      });

      for (const item of items) {
        orderDetails.push({
          order_detail_id: getNextOrderDetailId(),
          order_id: orderId,
          food_id: item.food_id,
          food_name: item.food_name,
          unit_price: item.price,
          quantity: item.quantity,
          subtotal: Number(item.subtotal.toFixed(2)),
        });
      }

      req.session.cart = {};
      req.session.lastOrderId = orderId;
      delete req.session.checkoutToken;
      saveDatabase();

      req.session.save(() => {
        res.redirect('/order-success.php');
      });
      return;
    }
  }

  res.render('checkout', {
    pageTitle: 'Checkout - CanteenEase',
    activePage: 'cart',
    error,
    items,
    total,
    csrfToken: req.session.checkoutToken,
  });
});

app.get(
  ['/order-success', '/order-success.php', '/order-sucess.php', '/my_token', '/my_token.php'],
  requireStudentWebsiteOpen,
  requireStudentLogin,
  (req: Request, res: Response) => {
    const userOrders = orders
      .filter((o) => o.user_id === req.session.userId)
      .sort((a, b) => b.order_id - a.order_id);

    const requestedId = Number(req.query.id || req.session.lastOrderId || 0);
    const activeOrder = userOrders.find((o) =>
      ['Pending', 'Accepted', 'Preparing', 'Ready for Pickup'].includes(o.status)
    );
    const order =
      userOrders.find((o) => o.order_id === requestedId) || activeOrder || userOrders[0] || null;

    const { preparingTokens, readyTokens } = getLiveQueueGroups();
    const isMyTokenPage = req.path.includes('my_token');

    res.render('order-success', {
      pageTitle: 'My Token & Live Queue - CanteenEase',
      activePage: isMyTokenPage ? 'token' : 'orders',
      order,
      items: order ? orderDetails.filter((d) => d.order_id === order.order_id) : [],
      queueAhead: order ? getQueueAheadCount(order) : 0,
      nowServingToken: getNowServingToken(),
      preparingTokens,
      readyTokens,
    });
  }
);

app.get(['/my_orders', '/my_orders.php'], requireStudentWebsiteOpen, requireStudentLogin, (req: Request, res: Response) => {
  const userOrders = orders
    .filter((o) => o.user_id === req.session.userId)
    .sort((a, b) => b.order_id - a.order_id);

  res.render('my_orders', {
    pageTitle: 'My Orders - CanteenEase',
    activePage: 'orders',
    orders: userOrders,
  });
});

app.get(
  ['/track_order', '/track_order.php', '/order-status'],
  requireStudentWebsiteOpen,
  requireStudentLogin,
  (req: Request, res: Response) => {
    const userOrders = orders
      .filter((o) => o.user_id === req.session.userId)
      .sort((a, b) => b.order_id - a.order_id);

    let orderId = Number(req.query.id || 0);
    if (!orderId && userOrders.length > 0) {
      const active = userOrders.find((o) =>
        ['Pending', 'Accepted', 'Preparing', 'Ready for Pickup'].includes(o.status)
      );
      orderId = (active || userOrders[0]).order_id;
    }

    const order = userOrders.find((o) => o.order_id === orderId) || null;
    const items = order ? orderDetails.filter((d) => d.order_id === order.order_id) : [];
    const { preparingTokens, readyTokens } = getLiveQueueGroups();

    res.render('track_order', {
      pageTitle: 'Live Queue & Order Status - CanteenEase',
      activePage: 'track',
      order,
      items,
      allUserOrders: userOrders,
      queueAhead: order ? getQueueAheadCount(order) : 0,
      nowServingToken: getNowServingToken(),
      preparingTokens,
      readyTokens,
    });
  }
);

app.get(['/api/order_status.php', '/api/order-status'], (req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store');
  if (!req.session.userId) {
    res.status(401).json({ success: false, message: 'Login required' });
    return;
  }

  const orderId = Number(req.query.order_id || 0);
  const order = orders.find(
    (o) => o.order_id === orderId && o.user_id === req.session.userId
  );

  if (!order) {
    res.status(404).json({ success: false, message: 'Order not found' });
    return;
  }

  const { preparingTokens, readyTokens } = getLiveQueueGroups();

  res.json({
    success: true,
    order: {
      order_id: order.order_id,
      pickup_token: order.pickup_token,
      queue_number: order.queue_number,
      queue_ahead: getQueueAheadCount(order),
      now_serving: getNowServingToken(),
      status: order.status,
      payment_method: order.payment_method,
      payment_status: order.payment_status,
    },
    queue: {
      preparing: preparingTokens.map((o) => o.pickup_token),
      ready: readyTokens.map((o) => o.pickup_token),
    },
  });
});

// ==========================================
// ADMIN & OWNER ROUTES
// ==========================================

app.get(['/admin/login', '/admin/login.php'], (req: Request, res: Response) => {
  if (req.session.adminId) {
    res.redirect('/admin/index.php');
    return;
  }
  if (!req.session.adminCsrf) {
    req.session.adminCsrf = generateToken();
  }
  res.render('admin/login', {
    pageTitle: 'Owner / Admin Login - CanteenEase',
    activePage: 'admin',
    error: '',
    adminCsrf: req.session.adminCsrf,
  });
});

app.post(['/admin/login', '/admin/login.php'], async (req: Request, res: Response) => {
  if (req.session.adminId) {
    res.redirect('/admin/index.php');
    return;
  }
  if (!req.session.adminCsrf) {
    req.session.adminCsrf = generateToken();
  }

  const csrf = String(req.body.csrf || '');
  if (!safeEqual(req.session.adminCsrf, csrf)) {
    req.session.adminCsrf = generateToken();
    res.status(403).render('admin/login', {
      pageTitle: 'Owner / Admin Login - CanteenEase',
      activePage: 'admin',
      error: 'Session cookie was missing or expired. Please try logging in again (ensure cookies are allowed in your browser).',
      adminCsrf: req.session.adminCsrf,
    });
    return;
  }

  const identifier = String(req.body.owner_name || req.body.email || '').trim();
  const password = String(req.body.password || '');
  const rememberMe = Boolean(req.body.remember_me);

  const admin = admins.find(
    (a) =>
      a.full_name.toLowerCase() === identifier.toLowerCase() ||
      (a.email && a.email.toLowerCase() === identifier.toLowerCase())
  );
  if (admin && (await bcrypt.compare(password, admin.password))) {
    req.session.adminId = admin.admin_id;
    req.session.adminName = admin.full_name;
    req.session.adminRole = admin.role;
    req.session.adminCsrf = generateToken();
    if (rememberMe) {
      req.session.cookie.maxAge = 30 * 24 * 60 * 60 * 1000;
    } else {
      req.session.cookie.maxAge = undefined;
    }
    req.session.save(() => {
      res.redirect('/admin/index.php');
    });
    return;
  }

  res.render('admin/login', {
    pageTitle: 'Owner / Admin Login - CanteenEase',
    activePage: 'admin',
    error: 'Invalid name/email or password.',
    adminCsrf: req.session.adminCsrf,
  });
});

app.get(['/admin/register', '/admin/register.php'], (_req: Request, res: Response) => {
  res.redirect('/admin/login.php');
});

app.post(['/admin/logout', '/admin/logout.php'], (req: Request, res: Response) => {
  const csrf = String(req.body.csrf || '');
  if (!req.session.adminCsrf || !safeEqual(req.session.adminCsrf, csrf)) {
    res.status(403).send('Invalid request');
    return;
  }
  delete req.session.adminId;
  delete req.session.adminName;
  delete req.session.adminRole;
  delete req.session.adminCsrf;
  res.redirect('/admin/login.php');
});

app.get(['/admin', '/admin/', '/admin/index.php'], requireAdminLogin, (req: Request, res: Response) => {
  const today = istDateString();
  const currentMonth = today.slice(0, 7);
  const weekDates = new Set(getLast7DaysDates());

  const todayOrders = orders.filter((o) => o.created_at.startsWith(today)).length;
  const monthOrdersCount = orders.filter((o) => o.created_at.startsWith(currentMonth)).length;
  const weekOrdersCount = orders.filter((o) => weekDates.has(o.created_at.slice(0, 10))).length;

  const activeSet = new Set<OrderStatus>(['Pending', 'Accepted', 'Preparing', 'Ready for Pickup']);
  const pendingOrders = orders.filter((o) => activeSet.has(o.status)).length;
  const totalFoods = foodItems.filter((f) => f.is_available === 1 && f.stock_count > 0).length;
  const outOfStockCount = foodItems.filter((f) => f.is_available === 0 || f.stock_count <= 0).length;

  const paidOrders = orders.filter((o) => o.payment_status === 'Paid' && o.status !== 'Cancelled');

  const todayIncome = paidOrders
    .filter((o) => o.paid_at && o.paid_at.startsWith(today))
    .reduce((sum, o) => sum + o.total_amount, 0);

  const weeklySales = paidOrders
    .filter((o) => o.paid_at && weekDates.has(o.paid_at.slice(0, 10)))
    .reduce((sum, o) => sum + o.total_amount, 0);

  const monthlySales = paidOrders
    .filter((o) => o.paid_at && o.paid_at.startsWith(currentMonth))
    .reduce((sum, o) => sum + o.total_amount, 0);

  const totalEarnings = paidOrders.reduce((sum, o) => sum + o.total_amount, 0);

  const onlineOrdersCount = orders.filter((o) => o.payment_method === 'Online').length;
  const offlineOrdersCount = orders.filter((o) => o.payment_method === 'Cash').length;

  // Live queue orders for Owner's main home page (sorted by queue order)
  const activeQueueOrders = orders
    .filter((o) => activeSet.has(o.status))
    .sort((a, b) => a.queue_number - b.queue_number)
    .map((o) => {
      const user = users.find((u) => u.user_id === o.user_id);
      const items = orderDetails.filter((d) => d.order_id === o.order_id);
      return {
        ...o,
        full_name: user?.full_name || 'Student',
        student_id_number: user?.student_id_number || '',
        items,
      };
    });

  // Real monthly food sales for chart (zero fake data)
  const monthOrderIds = new Set(
    orders
      .filter((o) => o.status !== 'Cancelled' && o.created_at.startsWith(currentMonth))
      .map((o) => o.order_id)
  );
  const itemQtyMap = new Map<string, number>();
  for (const d of orderDetails) {
    if (!monthOrderIds.has(d.order_id)) continue;
    itemQtyMap.set(d.food_name, (itemQtyMap.get(d.food_name) || 0) + d.quantity);
  }
  const monthlyItemSales = Array.from(itemQtyMap.entries())
    .map(([food_name, quantity]) => ({ food_name, quantity }))
    .sort((a, b) => b.quantity - a.quantity)
    .slice(0, 6);

  res.render('admin/index', {
    pageTitle: req.session.adminRole === 'admin' ? 'Admin Dashboard - CanteenEase' : 'Owner Dashboard - CanteenEase',
    activePage: 'admin_dashboard',
    adminName: req.session.adminName,
    adminRole: req.session.adminRole || 'owner',
    adminCsrf: req.session.adminCsrf,
    todayOrders,
    weekOrdersCount,
    monthOrdersCount,
    pendingOrders,
    totalFoods,
    totalFoodCount: foodItems.length,
    outOfStockCount,
    todayIncome,
    weeklySales,
    monthlySales,
    totalEarnings,
    onlineOrdersCount,
    offlineOrdersCount,
    nowServingToken: getNowServingToken(),
    activeQueueOrders,
    monthlyItemSales,
    ownersCount: admins.filter((a) => a.role === 'owner').length,
    studentsCount: users.length,
    totalOrdersAllTime: orders.length,
    siteSettings,
    statusMessage: String(req.query.msg || ''),
  });
});

// ADMIN MANAGEMENT: MANAGE OWNERS, ADD OWNER, MANAGE STUDENTS, WEBSITE MANAGEMENT
app.get(['/admin/owners', '/admin/owners.php'], requireAdminLogin, requireSuperAdmin, (req: Request, res: Response) => {
  const enrichedStudents = users.map((u) => ({
    ...u,
    ordersCount: orders.filter((o) => o.user_id === u.user_id).length,
  }));

  res.render('admin/owners', {
    pageTitle: 'Manage Owners - CanteenEase',
    activePage: 'admin_owners',
    ownersList: admins,
    studentsList: enrichedStudents,
    currentAdminId: req.session.adminId,
    siteSettings,
    adminCsrf: req.session.adminCsrf,
    error: '',
    success: String(req.query.msg || ''),
  });
});

app.get(['/admin/add_owner', '/admin/add_owner.php'], requireAdminLogin, requireSuperAdmin, (req: Request, res: Response) => {
  res.render('admin/add_owner', {
    pageTitle: 'Add Owner - CanteenEase',
    activePage: 'admin_add_owner',
    adminCsrf: req.session.adminCsrf,
    error: '',
    success: String(req.query.msg || ''),
  });
});

app.post(['/admin/add_owner', '/admin/add_owner.php'], requireAdminLogin, requireSuperAdmin, async (req: Request, res: Response) => {
  const csrf = String(req.body.csrf || '');
  if (!safeEqual(req.session.adminCsrf || '', csrf)) {
    res.status(403).send('Invalid request');
    return;
  }

  const fullName = String(req.body.full_name || '').trim();
  const email = String(req.body.email || '').trim();
  const password = String(req.body.password || '');

  let error = '';
  if (!fullName || !password) {
    error = 'Please enter owner name and password.';
  } else if (password.length < 4) {
    error = 'Password must be at least 4 characters.';
  } else if (
    admins.some(
      (a) =>
        a.full_name.toLowerCase() === fullName.toLowerCase() ||
        (email && a.email && a.email.toLowerCase() === email.toLowerCase())
    )
  ) {
    error = 'An owner with that name or email already exists.';
  }

  if (error) {
    res.render('admin/add_owner', {
      pageTitle: 'Add Owner - CanteenEase',
      activePage: 'admin_add_owner',
      adminCsrf: req.session.adminCsrf,
      error,
      success: '',
    });
    return;
  }

  const hashedPassword = await bcrypt.hash(password, 10);
  admins.push({
    admin_id: getNextAdminId(),
    full_name: fullName,
    email,
    role: 'owner',
    password: hashedPassword,
    created_at: istTimestampString(),
  });
  saveDatabase();

  res.redirect('/admin/owners.php?msg=' + encodeURIComponent(`Owner "${fullName}" added successfully!`));
});

app.post(['/admin/owners', '/admin/owners.php'], requireAdminLogin, requireSuperAdmin, async (req: Request, res: Response) => {
  const csrf = String(req.body.csrf || '');
  if (!safeEqual(req.session.adminCsrf || '', csrf)) {
    res.status(403).send('Invalid request');
    return;
  }

  const fullName = String(req.body.full_name || '').trim();
  const email = String(req.body.email || '').trim();
  const password = String(req.body.password || '');

  let error = '';
  if (!fullName || !password) {
    error = 'Please enter owner name and password.';
  } else if (password.length < 4) {
    error = 'Password must be at least 4 characters.';
  } else if (
    admins.some(
      (a) =>
        a.full_name.toLowerCase() === fullName.toLowerCase() ||
        (email && a.email && a.email.toLowerCase() === email.toLowerCase())
    )
  ) {
    error = 'An owner with that name or email already exists.';
  }

  if (error) {
    const enrichedStudents = users.map((u) => ({
      ...u,
      ordersCount: orders.filter((o) => o.user_id === u.user_id).length,
    }));
    res.render('admin/owners', {
      pageTitle: 'Manage Owners - CanteenEase',
      activePage: 'admin_owners',
      ownersList: admins,
      studentsList: enrichedStudents,
      currentAdminId: req.session.adminId,
      siteSettings,
      adminCsrf: req.session.adminCsrf,
      error,
      success: '',
    });
    return;
  }

  const hashedPassword = await bcrypt.hash(password, 10);
  admins.push({
    admin_id: getNextAdminId(),
    full_name: fullName,
    email,
    role: 'owner',
    password: hashedPassword,
    created_at: istTimestampString(),
  });
  saveDatabase();

  res.redirect('/admin/owners.php?msg=' + encodeURIComponent(`Owner "${fullName}" added successfully!`));
});

app.post(['/admin/remove_owner', '/admin/remove_owner.php'], requireAdminLogin, requireSuperAdmin, (req: Request, res: Response) => {
  const csrf = String(req.body.csrf || '');
  if (!safeEqual(req.session.adminCsrf || '', csrf)) {
    res.status(403).send('Invalid request');
    return;
  }

  const targetId = Number(req.body.admin_id || 0);
  if (targetId === req.session.adminId) {
    res.redirect('/admin/owners.php?msg=' + encodeURIComponent('Cannot remove your own active Admin account.'));
    return;
  }

  const idx = admins.findIndex((a) => a.admin_id === targetId && a.role !== 'admin');
  if (idx !== -1) {
    const removed = admins.splice(idx, 1)[0];
    saveDatabase();
    res.redirect('/admin/owners.php?msg=' + encodeURIComponent(`Removed owner "${removed.full_name}".`));
    return;
  }

  res.redirect('/admin/owners.php');
});

app.get(['/admin/students', '/admin/students.php'], requireAdminLogin, requireSuperAdmin, (req: Request, res: Response) => {
  const enrichedStudents = users.map((u) => ({
    ...u,
    ordersCount: orders.filter((o) => o.user_id === u.user_id).length,
  }));

  res.render('admin/students', {
    pageTitle: 'Manage Students - CanteenEase',
    activePage: 'admin_students',
    studentsList: enrichedStudents,
    adminCsrf: req.session.adminCsrf,
    success: String(req.query.msg || ''),
  });
});

app.post(['/admin/toggle_student', '/admin/toggle_student.php'], requireAdminLogin, requireSuperAdmin, (req: Request, res: Response) => {
  const csrf = String(req.body.csrf || '');
  if (!safeEqual(req.session.adminCsrf || '', csrf)) {
    res.status(403).send('Invalid request');
    return;
  }

  const targetUserId = Number(req.body.user_id || 0);
  const student = users.find((u) => u.user_id === targetUserId);
  if (student) {
    student.active = !student.active;
    saveDatabase();
    res.redirect(
      '/admin/students.php?msg=' +
        encodeURIComponent(
          student.active
            ? `Reactivated student "${student.full_name}".`
            : `Deactivated student "${student.full_name}".`
        )
    );
    return;
  }

  res.redirect('/admin/students.php');
});

app.post(['/admin/remove_student', '/admin/remove_student.php'], requireAdminLogin, requireSuperAdmin, (req: Request, res: Response) => {
  const csrf = String(req.body.csrf || '');
  if (!safeEqual(req.session.adminCsrf || '', csrf)) {
    res.status(403).send('Invalid request');
    return;
  }

  const targetUserId = Number(req.body.user_id || 0);
  const returnTo = req.body.return_to === 'students' ? '/admin/students.php' : '/admin/owners.php';
  const idx = users.findIndex((u) => u.user_id === targetUserId);
  if (idx !== -1) {
    const removed = users.splice(idx, 1)[0];
    saveDatabase();
    res.redirect(returnTo + '?msg=' + encodeURIComponent(`Removed student "${removed.full_name}".`));
    return;
  }

  res.redirect(returnTo);
});

app.get(['/admin/website', '/admin/website.php'], requireAdminLogin, requireSuperAdmin, (req: Request, res: Response) => {
  res.render('admin/website', {
    pageTitle: 'Website Management - CanteenEase',
    activePage: 'admin_website',
    siteSettings,
    ownersCount: admins.filter((a) => a.role === 'owner').length,
    studentsCount: users.length,
    totalOrders: orders.length,
    totalFoods: foodItems.length,
    adminCsrf: req.session.adminCsrf,
    success: String(req.query.msg || ''),
  });
});

app.post(['/admin/toggle_website', '/admin/toggle_website.php'], requireAdminLogin, requireSuperAdmin, (req: Request, res: Response) => {
  const csrf = String(req.body.csrf || '');
  if (!safeEqual(req.session.adminCsrf || '', csrf)) {
    res.status(403).send('Invalid request');
    return;
  }

  siteSettings.studentWebsiteOpen = !siteSettings.studentWebsiteOpen;
  if (typeof req.body.maintenance_message === 'string' && req.body.maintenance_message.trim()) {
    siteSettings.maintenanceMessage = req.body.maintenance_message.trim().slice(0, 300);
  }
  saveDatabase();

  const returnTo = req.body.return_to === 'website' ? '/admin/website.php' : '/admin/owners.php';
  res.redirect(
    returnTo +
      '?msg=' +
      encodeURIComponent(
        siteSettings.studentWebsiteOpen
          ? 'Student website is now OPEN for ordering.'
          : 'Student website has been PAUSED by Admin.'
      )
  );
});

// OWNER FOOD MANAGEMENT (ADD, REMOVE, UPDATE PRICE, UPDATE STOCK, FLAG OUT OF STOCK)
app.get(['/admin/food', '/admin/food.php'], requireOwnerOnly, (req: Request, res: Response) => {
  const foods = [...foodItems].map((f) => ({
    ...f,
    category_name: getCategoryName(f.category_id),
    resolvedImage: resolveFoodImage(f),
  }));

  res.render('admin/food', {
    pageTitle: 'Manage Menu - CanteenEase',
    activePage: 'owner_menu',
    foods,
    adminCsrf: req.session.adminCsrf,
    statusMessage: String(req.query.msg || ''),
  });
});

app.get(['/admin/stock', '/admin/stock.php'], requireOwnerOnly, (req: Request, res: Response) => {
  const foods = [...foodItems].map((f) => ({
    ...f,
    category_name: getCategoryName(f.category_id),
    resolvedImage: resolveFoodImage(f),
  }));

  res.render('admin/stock', {
    pageTitle: 'Stock Management - CanteenEase',
    activePage: 'owner_stock',
    foods,
    adminCsrf: req.session.adminCsrf,
    statusMessage: String(req.query.msg || ''),
  });
});

app.get(['/admin/add_food', '/admin/add_food.php'], requireOwnerOnly, (req: Request, res: Response) => {
  const sortedCategories = [...categories].sort((a, b) =>
    a.category_name.localeCompare(b.category_name)
  );
  res.render('admin/add_food', {
    pageTitle: 'Add New Food - CanteenEase',
    activePage: 'owner_add_food',
    categories: sortedCategories,
    error: '',
    adminCsrf: req.session.adminCsrf,
  });
});

app.post(
  ['/admin/add_food', '/admin/add_food.php'],
  requireOwnerOnly,
  (req: Request, res: Response, next: NextFunction) => {
    upload.single('food_photo')(req, res, (err) => {
      if (err) {
        const sortedCategories = [...categories].sort((a, b) =>
          a.category_name.localeCompare(b.category_name)
        );
        res.render('admin/add_food', {
          pageTitle: 'Add New Food - CanteenEase',
          activePage: 'owner_add_food',
          categories: sortedCategories,
          error: err instanceof Error ? err.message : 'Invalid food photo.',
          adminCsrf: req.session.adminCsrf,
        });
        return;
      }
      next();
    });
  },
  (req: Request, res: Response) => {
    const csrf = String(req.body.csrf || '');
    if (!safeEqual(req.session.adminCsrf || '', csrf)) {
      res.status(403).send('Invalid request');
      return;
    }

    const name = String(req.body.food_name || '').trim();
    const category = Number(req.body.category_id || 0);
    const description = String(req.body.description || '').trim();
    const price = Number(req.body.price || 0);
    const stockCount = Math.max(0, Math.floor(Number(req.body.stock_count ?? 20)));
    const uploadedDataUri = fileToDataUri(req.file);
    const image = uploadedDataUri || path.basename(String(req.body.image || '').trim());

    if (!name || category <= 0 || price <= 0) {
      const sortedCategories = [...categories].sort((a, b) =>
        a.category_name.localeCompare(b.category_name)
      );
      res.render('admin/add_food', {
        pageTitle: 'Add New Food - CanteenEase',
        activePage: 'owner_add_food',
        categories: sortedCategories,
        error: 'Please enter valid food name, category, and price.',
        adminCsrf: req.session.adminCsrf,
      });
      return;
    }

    foodItems.push({
      food_id: getNextFoodId(),
      category_id: category,
      food_name: name,
      description,
      price,
      image,
      rating: 0,
      rating_count: 0,
      stock_count: stockCount,
      is_available: stockCount > 0 ? 1 : 0,
      created_at: istTimestampString(),
    });
    saveDatabase();

    res.redirect('/admin/food.php?msg=' + encodeURIComponent(`Added "${name}" to the menu!`));
  }
);

app.post(['/admin/update_stock', '/admin/update_stock.php'], requireOwnerOnly, (req: Request, res: Response) => {
  const csrf = String(req.body.csrf || '');
  if (!safeEqual(req.session.adminCsrf || '', csrf)) {
    res.status(403).send('Invalid request');
    return;
  }

  const foodId = Number(req.body.food_id || 0);
  const food = foodItems.find((f) => f.food_id === foodId);
  const returnTo = req.body.return_to === 'stock' ? '/admin/stock.php' : '/admin/food.php';
  if (!food) {
    res.redirect(returnTo);
    return;
  }

  const action = String(req.body.action || 'set_stock');
  if (action === 'mark_finished') {
    food.stock_count = 0;
    food.is_available = 0;
  } else if (action === 'restock') {
    food.stock_count = Math.max(10, food.stock_count);
    food.is_available = 1;
  } else if (action === 'update_inline') {
    const newPrice = Number(req.body.price ?? food.price);
    const qty = Math.max(0, Math.floor(Number(req.body.stock_count ?? food.stock_count)));
    if (newPrice > 0) {
      food.price = Number(newPrice.toFixed(2));
    }
    food.stock_count = qty;
    food.is_available = qty > 0 ? 1 : 0;
  } else {
    const qty = Math.max(0, Math.floor(Number(req.body.stock_count ?? 0)));
    food.stock_count = qty;
    food.is_available = qty > 0 ? 1 : 0;
  }

  saveDatabase();
  res.redirect(returnTo + '?msg=' + encodeURIComponent(`Updated ${food.food_name} (₹${food.price.toFixed(2)}).`));
});

app.get(['/admin/edit_food', '/admin/edit_food.php'], requireOwnerOnly, (req: Request, res: Response) => {
  const foodId = Number(req.query.id || 0);
  const food = foodItems.find((f) => f.food_id === foodId);

  if (!food) {
    res.status(404).send('Food item not found.');
    return;
  }

  const sortedCategories = [...categories].sort((a, b) =>
    a.category_name.localeCompare(b.category_name)
  );

  res.render('admin/edit_food', {
    pageTitle: 'Edit Food - CanteenEase',
    activePage: 'owner_menu',
    food,
    categories: sortedCategories,
    error: '',
    adminCsrf: req.session.adminCsrf,
  });
});

app.post(
  ['/admin/edit_food', '/admin/edit_food.php'],
  requireOwnerOnly,
  (req: Request, res: Response, next: NextFunction) => {
    upload.single('food_photo')(req, res, (err) => {
      if (err) {
        const foodId = Number(req.query.id || 0);
        const food = foodItems.find((f) => f.food_id === foodId);
        const sortedCategories = [...categories].sort((a, b) =>
          a.category_name.localeCompare(b.category_name)
        );
        res.render('admin/edit_food', {
          pageTitle: 'Edit Food - CanteenEase',
          activePage: 'owner_menu',
          food,
          categories: sortedCategories,
          error: err instanceof Error ? err.message : 'Invalid food photo.',
          adminCsrf: req.session.adminCsrf,
        });
        return;
      }
      next();
    });
  },
  (req: Request, res: Response) => {
    const csrf = String(req.body.csrf || '');
    if (!safeEqual(req.session.adminCsrf || '', csrf)) {
      res.status(403).send('Invalid request');
      return;
    }

    const foodId = Number(req.query.id || 0);
    const food = foodItems.find((f) => f.food_id === foodId);

    if (!food) {
      res.status(404).send('Food item not found.');
      return;
    }

    const name = String(req.body.food_name || '').trim();
    const category = Number(req.body.category_id || 0);
    const description = String(req.body.description || '').trim();
    const price = Number(req.body.price || 0);
    const stockCount = Math.max(0, Math.floor(Number(req.body.stock_count ?? 0)));
    const available = req.body.is_available && stockCount > 0 ? 1 : 0;
    const uploadedDataUri = fileToDataUri(req.file);

    if (!name || category <= 0 || price <= 0) {
      const sortedCategories = [...categories].sort((a, b) =>
        a.category_name.localeCompare(b.category_name)
      );
      res.render('admin/edit_food', {
        pageTitle: 'Edit Food - CanteenEase',
        activePage: 'owner_menu',
        food,
        categories: sortedCategories,
        error: 'Please enter valid food details.',
        adminCsrf: req.session.adminCsrf,
      });
      return;
    }

    food.food_name = name;
    food.category_id = category;
    food.description = description;
    food.price = Number(price.toFixed(2));
    food.stock_count = available ? stockCount : 0;
    food.is_available = available;
    if (uploadedDataUri) {
      food.image = uploadedDataUri;
    }
    saveDatabase();

    res.redirect('/admin/food.php?msg=' + encodeURIComponent(`Saved changes to ${food.food_name}.`));
  }
);

app.post(['/admin/delete_food', '/admin/delete_food.php'], requireOwnerOnly, (req: Request, res: Response) => {
  const csrf = String(req.body.csrf || '');
  if (!safeEqual(req.session.adminCsrf || '', csrf)) {
    res.status(403).send('Invalid security token');
    return;
  }

  const foodId = Number(req.body.food_id || 0);
  const idx = foodItems.findIndex((f) => f.food_id === foodId);
  if (idx !== -1) {
    const removed = foodItems.splice(idx, 1)[0];
    saveDatabase();
    res.redirect('/admin/food.php?msg=' + encodeURIComponent(`Removed "${removed.food_name}" from menu.`));
    return;
  }

  res.redirect('/admin/food.php');
});

const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  Pending: ['Accepted', 'Preparing', 'Ready for Pickup', 'Cancelled'],
  Accepted: ['Preparing', 'Ready for Pickup', 'Cancelled'],
  Preparing: ['Ready for Pickup', 'Cancelled'],
  'Ready for Pickup': ['Completed'],
  Completed: [],
  Cancelled: [],
};

// Live Orders & Tokens (Owner can 1-click update, Admin can monitor read-only)
app.get(['/admin/order', '/admin/order.php'], requireAdminLogin, (req: Request, res: Response) => {
  const activeSet = new Set<OrderStatus>(['Pending', 'Accepted', 'Preparing', 'Ready for Pickup']);
  const enrichedOrders = [...orders]
    .filter((o) => (req.session.adminRole === 'owner' ? activeSet.has(o.status) : true))
    .sort((a, b) => a.queue_number - b.queue_number)
    .map((o) => {
      const user = users.find((u) => u.user_id === o.user_id);
      const items = orderDetails.filter((d) => d.order_id === o.order_id);
      return {
        ...o,
        full_name: user?.full_name || 'Student',
        student_id_number: user?.student_id_number || '',
        items,
      };
    });

  res.render('admin/order', {
    pageTitle: 'Live Orders & Tokens - CanteenEase',
    activePage: 'owner_orders',
    orders: enrichedOrders,
    transitions: ORDER_TRANSITIONS,
    nowServingToken: getNowServingToken(),
    adminRole: req.session.adminRole || 'owner',
    adminCsrf: req.session.adminCsrf,
    statusMessage: String(req.query.msg || ''),
  });
});

// Dedicated Owner 1-Click Order Action Handler (Paid / Preparing / Ready / Collected)
app.post(['/admin/order_action', '/admin/order_action.php'], requireOwnerOnly, (req: Request, res: Response) => {
  const csrf = String(req.body.csrf || '');
  if (!safeEqual(req.session.adminCsrf || '', csrf)) {
    res.status(403).send('Invalid request');
    return;
  }

  const orderId = Number(req.body.order_id || 0);
  const action = String(req.body.action || '');
  const returnTo = req.body.return_to === 'orders' ? '/admin/order.php' : '/admin/index.php';
  const order = orders.find((o) => o.order_id === orderId);

  if (!order) {
    res.redirect(returnTo);
    return;
  }

  let msg = '';
  if (action === 'paid') {
    if (order.payment_status !== 'Paid') {
      order.payment_status = 'Paid';
      if (!order.paid_at) {
        order.paid_at = istTimestampString();
      }
      msg = `Token ${order.pickup_token} marked as Paid.`;
    }
  } else if (action === 'preparing') {
    if (['Pending', 'Accepted', 'Preparing'].includes(order.status)) {
      order.status = 'Preparing';
      msg = `Token ${order.pickup_token} is now Preparing.`;
    }
  } else if (action === 'ready') {
    if (['Pending', 'Accepted', 'Preparing', 'Ready for Pickup'].includes(order.status)) {
      order.status = 'Ready for Pickup';
      msg = `Token ${order.pickup_token} is Ready for pickup!`;
    }
  } else if (action === 'collected') {
    if (order.payment_status !== 'Paid' && order.payment_method === 'Cash') {
      order.payment_status = 'Paid';
      if (!order.paid_at) {
        order.paid_at = istTimestampString();
      }
    }
    if (order.payment_status === 'Paid') {
      order.status = 'Completed';
      msg = `Token ${order.pickup_token} marked Collected.`;
    }
  }

  if (msg) {
    saveDatabase();
  }
  res.redirect(msg ? `${returnTo}?msg=${encodeURIComponent(msg)}` : returnTo);
});

app.post(['/admin/update_order', '/admin/update_order.php'], requireOwnerOnly, (req: Request, res: Response) => {
  const csrf = String(req.body.csrf || '');
  if (!safeEqual(req.session.adminCsrf || '', csrf)) {
    res.status(403).send('Invalid request');
    return;
  }

  const orderId = Number(req.body.order_id || 0);
  const status = String(req.body.status || '') as OrderStatus;
  const order = orders.find((o) => o.order_id === orderId);

  if (!order || !(ORDER_TRANSITIONS[order.status] || []).includes(status)) {
    res.status(400).send('Invalid order transition.');
    return;
  }

  let paymentStatus = order.payment_status;

  if (order.payment_method === 'Online' && paymentStatus !== 'Paid' && status !== 'Cancelled') {
    res.status(400).send('Online payment is not verified.');
    return;
  }

  if (status === 'Cancelled' && paymentStatus === 'Paid') {
    res.status(400).send('Paid orders require refund handling.');
    return;
  }

  if (status === 'Completed' && order.payment_method === 'Cash' && req.body.cash_received) {
    paymentStatus = 'Paid';
  }

  if (status === 'Completed' && paymentStatus !== 'Paid') {
    res.status(400).send('Confirm payment before completion.');
    return;
  }

  order.status = status;
  order.payment_status = paymentStatus;
  if (paymentStatus === 'Paid' && !order.paid_at) {
    order.paid_at = istTimestampString();
  }
  saveDatabase();

  res.redirect('/admin/order.php');
});

app.get(['/admin/order_history', '/admin/order_history.php'], requireOwnerOnly, (_req: Request, res: Response) => {
  const completedOrders = [...orders]
    .filter((o) => o.status === 'Completed' || o.status === 'Cancelled')
    .sort((a, b) => b.order_id - a.order_id)
    .map((o) => {
      const user = users.find((u) => u.user_id === o.user_id);
      const items = orderDetails.filter((d) => d.order_id === o.order_id);
      return {
        ...o,
        full_name: user?.full_name || 'Student',
        items,
      };
    });

  res.render('admin/order_history', {
    pageTitle: 'Order History - CanteenEase',
    activePage: 'owner_history',
    orders: completedOrders,
  });
});

// ==========================================
// SALES, MONTHLY ITEMS & ONLINE/OFFLINE REPORTS
// ==========================================

app.get(['/report/sales', '/report/sales.php'], requireOwnerOnly, (req: Request, res: Response) => {
  const today = istDateString();
  const weekDates = getLast7DaysDates();
  const weekDateSet = new Set(weekDates);

  let month = String(req.query.month || today.slice(0, 7));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    month = today.slice(0, 7);
  }

  const nonCancelledOrders = orders.filter((o) => o.status !== 'Cancelled');
  const paidOrders = nonCancelledOrders.filter((o) => o.payment_status === 'Paid' && o.paid_at);

  const totalEarnings = paidOrders.reduce((sum, o) => sum + o.total_amount, 0);
  const todayOrdersPlaced = nonCancelledOrders.filter((o) => o.created_at.startsWith(today)).length;
  const monthOrdersPlaced = nonCancelledOrders.filter((o) => o.created_at.startsWith(month)).length;
  const weekOrdersPlaced = nonCancelledOrders.filter((o) =>
    weekDateSet.has(o.created_at.slice(0, 10))
  ).length;

  const todayIncome = paidOrders
    .filter((o) => o.paid_at!.startsWith(today))
    .reduce((sum, o) => sum + o.total_amount, 0);

  const weeklyPaidOrders = paidOrders.filter((o) => weekDateSet.has(o.paid_at!.slice(0, 10)));
  const weeklySummary = {
    total_orders: weeklyPaidOrders.length,
    total_sales: weeklyPaidOrders.reduce((sum, o) => sum + o.total_amount, 0),
    online_sales: weeklyPaidOrders
      .filter((o) => o.payment_method === 'Online')
      .reduce((sum, o) => sum + o.total_amount, 0),
    cash_sales: weeklyPaidOrders
      .filter((o) => o.payment_method === 'Cash')
      .reduce((sum, o) => sum + o.total_amount, 0),
  };

  const weeklyBreakdown = weekDates.map((d) => {
    const dayPaid = weeklyPaidOrders.filter((o) => o.paid_at!.startsWith(d));
    const dayPlaced = nonCancelledOrders.filter((o) => o.created_at.startsWith(d));
    return {
      date: d,
      orders_placed: dayPlaced.length,
      paid_orders: dayPaid.length,
      sales: dayPaid.reduce((sum, o) => sum + o.total_amount, 0),
    };
  });

  const monthOrders = paidOrders.filter((o) => o.paid_at!.startsWith(month));

  const summary = {
    total_orders: monthOrders.length,
    total_sales: monthOrders.reduce((sum, o) => sum + o.total_amount, 0),
    online_sales: monthOrders
      .filter((o) => o.payment_method === 'Online')
      .reduce((sum, o) => sum + o.total_amount, 0),
    cash_sales: monthOrders
      .filter((o) => o.payment_method === 'Cash')
      .reduce((sum, o) => sum + o.total_amount, 0),
  };

  const dailyMap = new Map<string, { sale_date: string; total_orders: number; total_sales: number }>();
  for (const o of monthOrders) {
    const saleDate = o.paid_at!.slice(0, 10);
    const entry = dailyMap.get(saleDate) || {
      sale_date: saleDate,
      total_orders: 0,
      total_sales: 0,
    };
    entry.total_orders += 1;
    entry.total_sales += o.total_amount;
    dailyMap.set(saleDate, entry);
  }
  const dailySales = Array.from(dailyMap.values()).sort((a, b) =>
    b.sale_date.localeCompare(a.sale_date)
  );

  const monthlyMap = new Map<string, { sale_month: string; total_orders: number; total_sales: number }>();
  for (const o of paidOrders) {
    const saleMonth = o.paid_at!.slice(0, 7);
    const entry = monthlyMap.get(saleMonth) || {
      sale_month: saleMonth,
      total_orders: 0,
      total_sales: 0,
    };
    entry.total_orders += 1;
    entry.total_sales += o.total_amount;
    monthlyMap.set(saleMonth, entry);
  }
  const monthlySales = Array.from(monthlyMap.values()).sort((a, b) =>
    b.sale_month.localeCompare(a.sale_month)
  );

  res.render('report/sales', {
    pageTitle: 'Daily Income & Sales Report - CanteenEase',
    activePage: 'owner_income',
    month,
    todayOrdersPlaced,
    weekOrdersPlaced,
    monthOrdersPlaced,
    todayIncome,
    totalEarnings,
    weeklySummary,
    weeklyBreakdown,
    summary,
    dailySales,
    monthlySales,
  });
});

// SEPARATE PAGE: MONTHLY FOOD ITEMS ORDERED REPORT
app.get(['/report/monthly_items', '/report/monthly_items.php'], requireOwnerOnly, (req: Request, res: Response) => {
  const today = istDateString();
  let month = String(req.query.month || today.slice(0, 7));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    month = today.slice(0, 7);
  }

  const monthOrderIds = new Set(
    orders
      .filter((o) => o.status !== 'Cancelled' && o.created_at.startsWith(month))
      .map((o) => o.order_id)
  );

  const itemMap = new Map<
    number,
    { food_id: number; food_name: string; total_quantity: number; order_ids: Set<number>; total_revenue: number }
  >();

  for (const d of orderDetails) {
    if (!monthOrderIds.has(d.order_id)) continue;
    const entry = itemMap.get(d.food_id) || {
      food_id: d.food_id,
      food_name: d.food_name,
      total_quantity: 0,
      order_ids: new Set<number>(),
      total_revenue: 0,
    };
    entry.total_quantity += d.quantity;
    entry.order_ids.add(d.order_id);
    entry.total_revenue += d.subtotal;
    itemMap.set(d.food_id, entry);
  }

  const itemsReport = Array.from(itemMap.values())
    .map((entry) => ({
      food_id: entry.food_id,
      food_name: entry.food_name,
      total_quantity: entry.total_quantity,
      orders_count: entry.order_ids.size,
      total_revenue: entry.total_revenue,
    }))
    .sort((a, b) => b.total_quantity - a.total_quantity);

  const totalUnitsSold = itemsReport.reduce((sum, i) => sum + i.total_quantity, 0);
  const totalItemsRevenue = itemsReport.reduce((sum, i) => sum + i.total_revenue, 0);

  res.render('report/monthly_items', {
    pageTitle: 'Monthly Sales Report - CanteenEase',
    activePage: 'owner_monthly',
    month,
    itemsReport,
    totalUnitsSold,
    totalItemsRevenue,
  });
});

// SEPARATE PAGE: TOTAL ONLINE VS OFFLINE ORDERS REPORT
app.get(['/report/payment_orders', '/report/payment_orders.php'], requireOwnerOnly, (req: Request, res: Response) => {
  const filter = String(req.query.filter || 'all');

  const onlineOrders = orders.filter((o) => o.payment_method === 'Online');
  const offlineOrders = orders.filter((o) => o.payment_method === 'Cash');

  const onlineTotalAmount = onlineOrders
    .filter((o) => o.status !== 'Cancelled')
    .reduce((sum, o) => sum + o.total_amount, 0);
  const offlineTotalAmount = offlineOrders
    .filter((o) => o.status !== 'Cancelled')
    .reduce((sum, o) => sum + o.total_amount, 0);

  const filteredList = (
    filter === 'online' ? onlineOrders : filter === 'offline' ? offlineOrders : orders
  )
    .slice()
    .sort((a, b) => b.order_id - a.order_id)
    .map((o) => {
      const user = users.find((u) => u.user_id === o.user_id);
      return {
        ...o,
        student_name: user?.full_name || 'Student',
        student_id_number: user?.student_id_number || '',
      };
    });

  res.render('report/payment_orders', {
    pageTitle: 'Online and Offline Payment Report - CanteenEase',
    activePage: 'owner_payments',
    filter,
    onlineCount: onlineOrders.length,
    offlineCount: offlineOrders.length,
    totalCount: orders.length,
    onlineTotalAmount,
    offlineTotalAmount,
    ordersList: filteredList,
  });
});

app.get(['/report/export_sales', '/report/export_sales.php'], requireOwnerOnly, (req: Request, res: Response) => {
  const today = istDateString();
  const period = String(req.query.period || 'month');
  const month = String(req.query.month || today.slice(0, 7));

  if (period === 'month' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    res.status(400).send('Invalid month');
    return;
  }

  const weekDateSet = new Set(getLast7DaysDates());
  const rows = orders
    .filter((o) => {
      if (o.payment_status !== 'Paid' || o.status === 'Cancelled' || !o.paid_at) return false;
      if (period === 'week') return weekDateSet.has(o.paid_at.slice(0, 10));
      if (period === 'all') return true;
      return o.paid_at.startsWith(month);
    })
    .sort((a, b) => (a.paid_at || '').localeCompare(b.paid_at || ''));

  const escapeCsv = (val: unknown): string => {
    let s = String(val ?? '');
    if (/^[=+\-@\t\r]/.test(s)) {
      s = "'" + s;
    }
    return `"${s.replace(/"/g, '""')}"`;
  };

  const lines: string[] = [
    ['Order ID', 'Pickup Token', 'Amount INR', 'Payment Method', 'Payment Status', 'Payment Date']
      .map(escapeCsv)
      .join(','),
  ];

  for (const r of rows) {
    lines.push(
      [r.order_id, r.pickup_token, r.total_amount.toFixed(2), r.payment_method, r.payment_status, r.paid_at]
        .map(escapeCsv)
        .join(',')
    );
  }

  const fileSuffix = period === 'week' ? 'weekly' : period === 'all' ? 'all-time' : month;
  res.set('Content-Type', 'text/csv; charset=UTF-8');
  res.set('Content-Disposition', `attachment; filename="sales-${fileSuffix}.csv"`);
  res.send('\uFEFF' + lines.join('\r\n'));
});

// ==========================================
// PAYMENT GATEWAY STUBS
// ==========================================

app.post('/payment/create_order.php', (_req: Request, res: Response) => {
  res.status(503).json({
    success: false,
    message: 'Payment service is not configured',
  });
});

app.post('/payment/verify_payement.php', (_req: Request, res: Response) => {
  res.status(503).json({
    success: false,
    message: 'Payment service is not configured',
  });
});

app.post('/payment/webhook.php', (_req: Request, res: Response) => {
  res.status(501).json({
    error: 'Not yet migrated',
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`CanteenEase server running on http://0.0.0.0:${PORT}`);
});
