require("dotenv").config();

// Quick visibility into which chatbot provider will be used, printed once
// at startup — helps confirm a key was actually picked up from .env.
if (process.env.GROQ_API_KEY) {
  console.log(
    `🤖 Chatbot: Groq key detected (starts with "${process.env.GROQ_API_KEY.slice(0, 8)}...") — will use Groq (openai/gpt-oss-20b).`
  );
} else if (process.env.OPENAI_API_KEY) {
  console.log("🤖 Chatbot: OpenAI key detected — will use OpenAI (gpt-4o-mini).");
} else {
  console.log("🤖 Chatbot: no OPENAI_API_KEY or GROQ_API_KEY found — using rule-based fallback only.");
}

const express = require("express");
const cors = require("cors");
const path = require("path");
const helmet = require("helmet");
const morgan = require("morgan");
const compression = require("compression");
const rateLimit = require("express-rate-limit");

const connectDB = require("./config/db");
const { notFound, errorHandler } = require("./middleware/errorMiddleware");
const { apiCache } = require("./middleware/cacheMiddleware");

const authRoutes = require("./routes/authRoutes");
const productRoutes = require("./routes/productRoutes");
const cartRoutes = require("./routes/cartRoutes");
const orderRoutes = require("./routes/orderRoutes");
const aiRoutes = require("./routes/aiRoutes");
const categoryRoutes = require("./routes/categoryRoutes");
const brandRoutes = require("./routes/brandRoutes");
const reviewRoutes = require("./routes/reviewRoutes");
const settingsRoutes = require("./routes/settingsRoutes");
const adminRoutes = require("./routes/adminRoutes");
const couponRoutes = require("./routes/couponRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const contactRoutes = require("./routes/contactRoutes");

const app = express();

// Render runs behind ONE proxy. Without this, every visitor looks like the same
// IP, so rate limits (login attempts) would be shared by everyone.
app.set("trust proxy", 1);

/* ---------------------------------------------------------
   SECURITY & PERFORMANCE MIDDLEWARE (industrial best practice)
--------------------------------------------------------- */
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  })
);
app.use(compression());
app.use(cors());
app.use(express.json({ limit: "1mb" }));
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many requests, please try again later." },
});
app.use("/api", apiLimiter);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  // Only failed attempts count toward the limit — a person who keeps
  // logging in successfully (e.g. testing the admin OTP flow) never gets
  // blocked; only repeated wrong-password/OTP tries do.
  skipSuccessfulRequests: true,
  message: { success: false, message: "Too many auth attempts, please try again later." },
});
app.use("/api/auth/login", authLimiter);
app.use("/api/auth/register", authLimiter);

// Admin portal: stricter, only 10 failed attempts per 15 minutes
const adminAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { success: false, message: "Too many admin login attempts, please try again later." },
});
app.use("/api/auth/admin-login", adminAuthLimiter);

// Admin password reset: max 5 requests per 15 minutes (all requests count)
const adminResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many reset attempts, please try again later." },
});
app.use("/api/auth/admin-forgot-password", adminResetLimiter);
app.use("/api/auth/admin-reset-password", adminResetLimiter);

/* DATABASE */
connectDB();

/* HEALTH CHECK */
app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    status: "OK",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

/* API ROUTES */
app.use("/api", apiCache);
app.use("/api/auth", authRoutes);
app.use("/api/products", productRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/brands", brandRoutes);
app.use("/api/reviews", reviewRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/coupons", couponRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/contact", contactRoutes);

/* STATIC FRONTEND */
// Let browsers reuse CSS, JS and images for 10 minutes; HTML is always rechecked.
app.use(
  express.static(path.join(__dirname, "../frontend"), {
    maxAge: "10m",
    setHeaders: (res, filePath) => {
      if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
    },
  })
);

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "../frontend/index.html"));
});

/* ERROR HANDLING (must be last) */
app.use(notFound);
app.use(errorHandler);

/* START SERVER */
const PORT = process.env.PORT || 5000;
const server = app.listen(PORT, () => {
  console.log(`🚀 Server running in ${process.env.NODE_ENV || "development"} mode on http://localhost:${PORT}`);
});

process.on("unhandledRejection", (err) => {
  console.error(`❌ Unhandled Rejection: ${err.message}`);
  server.close(() => process.exit(1));
});

process.on("SIGTERM", () => {
  console.log("SIGTERM received, shutting down gracefully");
  server.close(() => console.log("Process terminated"));
});
