const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { sendEmail } = require("../utils/emailService");
const { escapeHtml } = require("../utils/escapeHtml");

const generateToken = (id) => {
  return jwt.sign({ id }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRE || "7d",
  });
};

// A real-looking address: something@something.tld — rejects junk like "asdf" or "a@a"
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/;
// At least 8 chars, one uppercase letter, one lowercase letter, and one digit
const STRONG_PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/;

// @route  POST /api/auth/register
exports.registerUser = async (req, res) => {
  try {
    const { name, email, password } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ message: "Please enter your name" });
    }
    if (!email || !EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({ message: "Please enter a valid email address" });
    }
    if (!password || !STRONG_PASSWORD_REGEX.test(password)) {
      return res.status(400).json({
        message: "Password must be at least 8 characters and include an uppercase letter, a lowercase letter, and a number",
      });
    }

    const userExists = await User.findOne({ email });
    if (userExists) {
      return res.status(400).json({ message: "User already exists" });
    }

    const user = await User.create({ name, email, password });

    res.status(201).json({
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      token: generateToken(user._id),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route  POST /api/auth/login
exports.loginUser = async (req, res) => {
  try {
    const { email, password, deviceKey } = req.body;
    const user = await User.findOne({ email });

    if (user && (await user.matchPassword(password))) {
      // Admin accounts sign in from the separate admin portal
      // (admin-login.html), not from the customer login page.
      if (user.role === "admin") {
        return res
          .status(401)
          .json({ message: "Admins must sign in from the Admin Portal (admin-login.html)" });
      }

      res.json({
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        token: generateToken(user._id),
      });
    } else {
      res.status(401).json({ message: "Invalid email or password" });
    }
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Constant-time comparison of the browser's device key with ADMIN_DEVICE_KEY.
// If the key is missing or shorter than 16 characters, admin login is disabled.
function isValidDeviceKey(provided) {
  const required = process.env.ADMIN_DEVICE_KEY;
  if (!required || required.length < 16) {
    console.warn("ADMIN_DEVICE_KEY is missing or shorter than 16 characters: admin login is disabled.");
    return false;
  }
  if (typeof provided !== "string" || !provided) return false;
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(required).digest();
  return crypto.timingSafeEqual(a, b);
}

// @route  POST /api/auth/admin-login
// Separate sign-in for the Admin Portal. Only accounts with role "admin"
// can pass, and ONLY from a browser that was authorised with the secret
// device key (admin-device.html). Even with the right email and password,
// any other browser or device is refused.
exports.adminLogin = async (req, res) => {
  try {
    const { email, password, deviceKey } = req.body;
    const fail = { message: "Invalid admin email or password" };

    const user = await User.findOne({ email });
    if (!user || user.role !== "admin" || !(await user.matchPassword(password))) {
      return res.status(401).json(fail);
    }

    // The device key is always required (fails closed if it is not configured).
    if (!isValidDeviceKey(deviceKey)) {
      return res.status(401).json(fail);
    }

    res.json({
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      token: generateToken(user._id),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route  POST /api/auth/admin-forgot-password
// Admin password reset, step 1. Works only from an authorised device (device
// key) and only for admin accounts. The answer is always the same message, so
// nobody can find out which emails exist.
exports.adminForgotPassword = async (req, res) => {
  try {
    const { email, deviceKey } = req.body;
    const genericMsg = {
      message: "If this is an admin email and this device is authorised, a reset link has been sent.",
    };

    if (!isValidDeviceKey(deviceKey)) return res.json(genericMsg);
    const user = await User.findOne({ email, role: "admin" });
    if (!user) return res.json(genericMsg);

    const rawToken = crypto.randomBytes(32).toString("hex");
    user.resetPasswordToken = crypto.createHash("sha256").update(rawToken).digest("hex");
    user.resetPasswordExpire = Date.now() + 15 * 60 * 1000; // 15 minutes
    await user.save();

    const base = (process.env.ADMIN_BASE_URL || process.env.FRONTEND_URL || "http://localhost:5000").replace(/\/+$/, "");
    const resetUrl = base + "/admin-reset.html?token=" + rawToken;

    // Local testing helper: print the link in the server window (never in production)
    if (process.env.NODE_ENV !== "production") {
      console.log("[DEV] Admin password reset link: " + resetUrl);
    }

    sendEmail({
      to: user.email,
      subject: "Reset your ShopAI admin password",
      html: `
        <p>Hi ${escapeHtml(user.name)},</p>
        <p>An admin password reset was requested from your authorised device. This link expires in 15 minutes.</p>
        <p><a href="${resetUrl}">${resetUrl}</a></p>
        <p>If you did not request this, ignore this email. Your password stays the same.</p>
      `,
    }).catch((err) => console.error("Admin reset email failed:", err && err.message));

    res.json(genericMsg);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route  PUT /api/auth/admin-reset-password/:token
// Admin password reset, step 2. Needs the device key too, and does NOT log
// anyone in: the admin must sign in again from the Admin Portal.
exports.adminResetPassword = async (req, res) => {
  try {
    const { password, deviceKey } = req.body;
    const invalid = {
      message: "This reset link is invalid or has expired, or this device is not authorised.",
    };

    if (!isValidDeviceKey(deviceKey)) return res.status(400).json(invalid);
    if (!password || !STRONG_PASSWORD_REGEX.test(password)) {
      return res.status(400).json({
        message: "Password must be at least 8 characters and include an uppercase letter, a lowercase letter, and a number",
      });
    }

    const hashedToken = crypto.createHash("sha256").update(req.params.token).digest("hex");
    const user = await User.findOne({
      resetPasswordToken: hashedToken,
      resetPasswordExpire: { $gt: Date.now() },
      role: "admin",
    });
    if (!user) return res.status(400).json(invalid);

    user.password = password; // pre-save hook hashes it
    user.resetPasswordToken = undefined;
    user.resetPasswordExpire = undefined;
    await user.save();

    res.json({ message: "Password reset. Please sign in from the Admin Portal." });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route  POST /api/auth/verify-admin-otp
// Completes admin login after loginUser returned { otpRequired: true }.
exports.verifyAdminOtp = async (req, res) => {
  try {
    const { email, otp } = req.body;
    if (!email || !otp) {
      return res.status(400).json({ message: "Email and code are required" });
    }

    const user = await User.findOne({ email, role: "admin" });
    const genericError = { message: "Invalid or expired code" };

    if (!user || !user.adminOtpHash || !user.adminOtpExpire) {
      return res.status(401).json(genericError);
    }
    if (user.adminOtpExpire < Date.now()) {
      user.adminOtpHash = undefined;
      user.adminOtpExpire = undefined;
      await user.save();
      return res.status(401).json(genericError);
    }

    const hashedInput = crypto.createHash("sha256").update(String(otp)).digest("hex");
    if (hashedInput !== user.adminOtpHash) {
      return res.status(401).json(genericError);
    }

    // Code is single-use — clear it immediately so it can't be replayed.
    user.adminOtpHash = undefined;
    user.adminOtpExpire = undefined;
    await user.save();

    res.json({
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      token: generateToken(user._id),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route  GET /api/auth/profile
exports.getProfile = async (req, res) => {
  res.json(req.user);
};

// @route  GET /api/auth/users (admin)
exports.getAllUsers = async (req, res) => {
  try {
    const users = await User.find().select("-password").sort({ createdAt: -1 }).lean();
    res.json(users);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route  GET /api/auth/addresses
exports.getAddresses = async (req, res) => {
  res.json(req.user.addresses || []);
};

// @route  POST /api/auth/addresses
exports.addAddress = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    const { label, fullName, phone, addressLine, city, state, pincode, isDefault } = req.body;

    if (!fullName || !phone || !addressLine || !city || !state || !pincode) {
      return res.status(400).json({ message: "All address fields are required" });
    }
    if (!/^[6-9]\d{9}$/.test(phone.trim())) {
      return res.status(400).json({ message: "Please enter a valid 10-digit phone number (digits only)" });
    }

    if (isDefault) user.addresses.forEach((a) => (a.isDefault = false));

    user.addresses.push({
      label: label || "Home",
      fullName,
      phone,
      addressLine,
      city,
      state,
      pincode,
      isDefault: isDefault || user.addresses.length === 0,
    });

    await user.save();
    res.status(201).json(user.addresses);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route  DELETE /api/auth/addresses/:addressId
exports.deleteAddress = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    user.addresses = user.addresses.filter((a) => a._id.toString() !== req.params.addressId);
    await user.save();
    res.json(user.addresses);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route  GET /api/auth/wishlist
exports.getWishlist = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).populate("wishlist");
    res.json(user.wishlist);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route  POST /api/auth/wishlist/:productId (toggle add/remove)
exports.toggleWishlist = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    const { productId } = req.params;
    const exists = user.wishlist.some((id) => id.toString() === productId);

    if (exists) {
      user.wishlist = user.wishlist.filter((id) => id.toString() !== productId);
    } else {
      user.wishlist.push(productId);
    }

    await user.save();
    res.json({ wishlist: user.wishlist, added: !exists });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route  POST /api/auth/forgot-password
// Always responds with the same generic message whether or not the email
// exists — this stops someone from using this endpoint to check which
// emails are registered ShopAI accounts.
exports.forgotPassword = async (req, res) => {
  try {
    const user = await User.findOne({ email: req.body.email });
    const genericMsg = { message: "If an account with that email exists, a reset link has been sent." };

    if (!user) return res.json(genericMsg);
    // Admin accounts reset their password from the Admin Portal only.
    if (user.role === "admin") return res.json(genericMsg);

    const rawToken = crypto.randomBytes(32).toString("hex");
    user.resetPasswordToken = crypto.createHash("sha256").update(rawToken).digest("hex");
    user.resetPasswordExpire = Date.now() + 30 * 60 * 1000; // 30 minutes
    await user.save();

    const resetUrl = `${process.env.FRONTEND_URL || "http://127.0.0.1:5501/frontend"}/reset-password.html?token=${rawToken}`;

    // Fire-and-forget: Render's free tier blocks outbound SMTP, so an
    // awaited send here would hang the request forever. The generic
    // response goes out immediately regardless of whether the email
    // ultimately succeeds.
    sendEmail({
      to: user.email,
      subject: "Reset your ShopAI password",
      html: `
        <p>Hi ${escapeHtml(user.name)},</p>
        <p>You requested a password reset. Click the link below to set a new password. This link expires in 30 minutes.</p>
        <p><a href="${resetUrl}">${resetUrl}</a></p>
        <p>If you didn't request this, you can safely ignore this email.</p>
      `,
    }).catch(() => {});

    res.json(genericMsg);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route  PUT /api/auth/reset-password/:token
exports.resetPassword = async (req, res) => {
  try {
    if (!req.body.password || !STRONG_PASSWORD_REGEX.test(req.body.password)) {
      return res.status(400).json({
        message: "Password must be at least 8 characters and include an uppercase letter, a lowercase letter, and a number",
      });
    }
    const hashedToken = crypto.createHash("sha256").update(req.params.token).digest("hex");
    const user = await User.findOne({
      resetPasswordToken: hashedToken,
      resetPasswordExpire: { $gt: Date.now() },
    });

    if (!user || user.role === "admin") {
      return res.status(400).json({ message: "This reset link is invalid or has expired. Please request a new one." });
    }

    user.password = req.body.password; // pre-save hook hashes it
    user.resetPasswordToken = undefined;
    user.resetPasswordExpire = undefined;
    await user.save();

    res.json({
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      token: generateToken(user._id), // log them straight in after reset
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
