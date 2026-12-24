const Order = require("../models/Order");
const Product = require("../models/Product");
const Coupon = require("../models/Coupon");
const Settings = require("../models/Settings");
const PaymentClaim = require("../models/PaymentClaim");
const { getShippingQuote } = require("../utils/shippingCalculator");
const { validateCoupon } = require("../utils/couponValidator");
const { verifyRazorpayPayment, verifyCashfreePayment } = require("./paymentController");
const { refundPayment } = require("../utils/refund");
const { getValidCart } = require("../utils/cartItems");
const { escapeHtml } = require("../utils/escapeHtml");
const { sendEmail } = require("../utils/emailService");

const GATEWAY_NAMES = { razorpay: "Razorpay", cashfree: "Cashfree" };
// Orders that did not end in a sale are left out of revenue and earnings
const NOT_A_SALE = ["cancelled", "returned"];

// Small shared formatter for order confirmation / status update emails.
function orderEmailHtml(order, heading, extraLine = "") {
  const itemsHtml = order.items
    .map((i) => `<li>${escapeHtml(i.name)} × ${i.quantity} — ₹${i.price * i.quantity}</li>`)
    .join("");
  return `
    <h2>${escapeHtml(heading)}</h2>
    <p>Order #${order._id.toString().slice(-6)}</p>
    ${extraLine ? `<p>${escapeHtml(extraLine)}</p>` : ""}
    <ul>${itemsHtml}</ul>
    <p><strong>Total: ₹${order.totalAmount}</strong></p>
    <p>Payment: ${order.paymentMethod}${order.isPaid ? " (Paid)" : " (Pending)"}</p>
    <p>Shipping to: ${escapeHtml(order.shippingAddress?.address)}, ${escapeHtml(order.shippingAddress?.city)}, ${escapeHtml(order.shippingAddress?.state)} - ${escapeHtml(order.shippingAddress?.postalCode)}</p>
  `;
}

// Shared refund step for cancel and return. Updates `order` but does not save
// it. A failed gateway call leaves refundStatus "pending", never "refunded".
async function refundOrder(order, status, actor) {
  if (order.paymentMethod === "COD") {
    // Nothing to call online; the admin hands back the cash
    order.refundStatus = "refunded";
    order.refundAmount = order.totalAmount;
    order.refundedAt = new Date();
    order.statusHistory.push({ status, note: `${actor}. ₹${order.totalAmount} refund (COD — cash returned) recorded.` });
    return;
  }
  try {
    const { gateway, refundId } = await refundPayment({
      gateway: order.paymentGateway,
      razorpayPaymentId: order.razorpayPaymentId,
      cashfreeOrderId: order.cashfreeOrderId,
      amount: order.totalAmount,
    });
    order[`${gateway}RefundId`] = refundId;
    order.refundStatus = "refunded";
    order.refundAmount = order.totalAmount;
    order.refundedAt = new Date();
    order.statusHistory.push({
      status,
      note: `${actor}. ₹${order.totalAmount} refunded via ${GATEWAY_NAMES[gateway]} (refund id: ${refundId}).`,
    });
  } catch (err) {
    order.refundStatus = "pending";
    order.statusHistory.push({
      status,
      note: `${actor}, but the refund call failed: ${err?.error?.description || err.message || err}. Needs manual follow-up.`,
    });
  }
}

const restock = (items) =>
  Promise.all(items.map((i) => Product.findByIdAndUpdate(i.product, { $inc: { stock: i.quantity } })));

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// @route POST /api/orders
exports.placeOrder = async (req, res) => {
  let payment = null; // set once a real online payment is verified and claimed
  let claimId;
  const reserved = [];
  let couponReserved;
  let order;
  let cart;

  try {
    const { shippingAddress, paymentGateway, couponCode } = req.body;
    const paymentMethod = req.body.paymentMethod || "COD";
    if (!["COD", "UPI", "Card"].includes(paymentMethod)) {
      return res.status(400).json({ message: "Invalid payment method" });
    }

    if (paymentMethod !== "COD") {
      const verify = paymentGateway === "cashfree" ? verifyCashfreePayment : verifyRazorpayPayment;
      const verified = await verify(req.body, req.user._id);
      if (!verified) {
        return res.status(400).json({ message: "Payment verification failed. Please try again." });
      }

      // Same payment sent again: give back the order it already created
      const existing = await Order.findOne({ [`${verified.gateway}OrderId`]: verified.orderId });
      if (existing) {
        if (existing.user.toString() === req.user._id.toString()) return res.json(existing);
        return res.status(400).json({ message: "This payment has already been used." });
      }
      claimId = `${verified.gateway}:${verified.orderId}`;
      try {
        await PaymentClaim.create({ _id: claimId, user: req.user._id });
      } catch (err) {
        if (err.code !== 11000) throw err;
        return res.status(409).json({ message: "This payment is already processed or in progress. Check My Orders." });
      }
      payment = verified;
    }

    if (!shippingAddress || !shippingAddress.address || !shippingAddress.city || !shippingAddress.postalCode) {
      throw fail("Complete shipping address is required");
    }

    cart = await getValidCart(req.user._id);
    if (!cart || cart.items.length === 0) throw fail("Cart is empty");

    const settings = await Settings.findOne().lean();
    const commissionRate = settings?.sellerCommissionRate ?? 10;

    const items = cart.items.map((i) => {
      const lineTotal = i.product.price * i.quantity;
      const hasSeller = !!i.product.seller;
      const commissionAmount = hasSeller ? Math.round(lineTotal * (commissionRate / 100) * 100) / 100 : 0;
      return {
        product: i.product._id,
        name: i.product.name,
        price: i.product.price,
        quantity: i.quantity,
        image: i.product.image,
        seller: i.product.seller || null,
        commissionRate: hasSeller ? commissionRate : 0,
        commissionAmount,
        sellerEarning: hasSeller ? Math.round((lineTotal - commissionAmount) * 100) / 100 : 0,
      };
    });

    const itemsSubtotal = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
    const { shippingCost, etaDays, zoneName } = await getShippingQuote(shippingAddress.city, itemsSubtotal);

    // Coupon is re-validated here server-side (never trust a discount amount sent from the client)
    let discountAmount = 0;
    let appliedCouponCode;
    if (couponCode) {
      let result;
      try {
        result = await validateCoupon(couponCode, itemsSubtotal);
      } catch (err) {
        throw fail(err.message);
      }
      discountAmount = result.discountAmount;
      appliedCouponCode = result.coupon.code;
    }

    const totalAmount = Math.max(0, itemsSubtotal + shippingCost - discountAmount);

    if (payment && Math.round(payment.amount * 100) !== Math.round(totalAmount * 100)) {
      throw fail("Your cart or price changed after payment");
    }

    // Take stock one product at a time, only if enough is left
    for (const i of items) {
      const updated = await Product.findOneAndUpdate(
        { _id: i.product, stock: { $gte: i.quantity } },
        { $inc: { stock: -i.quantity } }
      );
      if (!updated) throw fail(`${i.name} is out of stock`);
      reserved.push(i);
    }

    if (appliedCouponCode) {
      const coupon = await Coupon.findOneAndUpdate(
        {
          code: appliedCouponCode,
          $or: [
            { usageLimit: null },
            { usageLimit: 0 },
            { $expr: { $lt: ["$usedCount", "$usageLimit"] } },
          ],
        },
        { $inc: { usedCount: 1 } }
      );
      if (!coupon) throw fail("This coupon has reached its usage limit.");
      couponReserved = appliedCouponCode;
    }

    const isPaid = !!payment;
    order = await Order.create({
      user: req.user._id,
      items,
      itemsSubtotal,
      shippingCost,
      shippingZoneName: zoneName,
      estimatedDeliveryDays: etaDays,
      couponCode: appliedCouponCode,
      discountAmount,
      totalAmount,
      shippingAddress,
      paymentMethod,
      isPaid,
      paidAt: isPaid ? new Date() : undefined,
      paymentGateway: payment?.gateway,
      ...(payment && {
        [`${payment.gateway}OrderId`]: payment.orderId,
        [`${payment.gateway}PaymentId`]: payment.paymentId,
      }),
      razorpaySignature: payment?.gateway === "razorpay" ? req.body.razorpaySignature : undefined,
      statusHistory: [{ status: "pending", note: "Order placed successfully" }],
    });
  } catch (error) {
    // Undo everything, and send the money back if it was already taken
    await restock(reserved).catch((e) => console.error("Restock failed:", e));
    if (couponReserved) {
      await Coupon.updateOne({ code: couponReserved }, { $inc: { usedCount: -1 } }).catch(() => {});
    }
    let message = error.message;
    if (payment) {
      let note;
      try {
        const { refundId } = await refundPayment({
          gateway: payment.gateway,
          razorpayPaymentId: payment.paymentId,
          cashfreeOrderId: payment.orderId,
          amount: payment.amount,
        });
        note = `Order failed (${error.message}). Refunded ₹${payment.amount}, refund id ${refundId}.`;
        message += `. Your payment of ₹${payment.amount} has been refunded.`;
      } catch (refundError) {
        note = `Order failed (${error.message}). REFUND FAILED for ₹${payment.amount}: ${refundError.message}`;
        message += `. Refund could not be started, please contact support with reference ${payment.orderId}.`;
      }
      console.error(claimId, note);
      await PaymentClaim.updateOne({ _id: claimId }, { note }).catch(() => {});
    }
    return res.status(error.status || 500).json({ message });
  }

  // The order exists now, so a failure below must not undo or refund it
  cart.items = [];
  await cart.save().catch((e) => console.error("Could not clear cart:", e));

  // Fire-and-forget: don't make the customer wait on email delivery
  sendEmail({
    to: req.user.email,
    subject: `Order Confirmed — #${order._id.toString().slice(-6)}`,
    html: orderEmailHtml(order, `Thanks for your order, ${req.user.name}!`, "We've received your order and it's now being processed."),
  }).catch(() => {});

  res.status(201).json(order);
};

// @route GET /api/orders/my
exports.getMyOrders = async (req, res) => {
  try {
    const orders = await Order.find({ user: req.user._id }).sort({ createdAt: -1 }).lean();
    res.json(orders);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route GET /api/orders/:id
exports.getOrderById = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).populate("user", "name email");
    if (!order) return res.status(404).json({ message: "Order not found" });

    const isOwner = order.user._id.toString() === req.user._id.toString();
    if (!isOwner && req.user.role !== "admin") {
      return res.status(403).json({ message: "Not authorized to view this order" });
    }
    res.json(order);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route PUT /api/orders/:id/cancel (user — only own, only if not shipped/delivered yet)
exports.cancelOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Order not found" });

    if (order.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: "Not authorized to cancel this order" });
    }

    // Atomic switch, so two clicks can never refund or restock twice
    const cancelled = await Order.findOneAndUpdate(
      { _id: order._id, status: { $in: ["pending", "processing"] } },
      { $set: { status: "cancelled" } },
      { returnDocument: "after" }
    );
    if (!cancelled) {
      return res.status(400).json({ message: `Order already ${order.status}, cannot be cancelled` });
    }

    cancelled.cancelReason = req.body.reason || "Cancelled by customer";
    cancelled.statusHistory.push({ status: "cancelled", note: cancelled.cancelReason });
    if (cancelled.paymentMethod !== "COD" && cancelled.isPaid) {
      await refundOrder(cancelled, "cancelled", "Order cancelled");
    }
    await cancelled.save();
    await restock(cancelled.items);

    // Notify the customer that their cancellation went through
    sendEmail({
      to: req.user.email,
      subject: `Order Cancelled — #${cancelled._id.toString().slice(-6)}`,
      html: orderEmailHtml(cancelled, "Your order was cancelled", cancelled.cancelReason),
    }).catch(() => {});

    res.json(cancelled);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route PUT /api/orders/:id/return-request (user — only own order, only if delivered)
exports.requestReturn = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Order not found" });

    if (order.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: "Not authorized to return this order" });
    }

    if (order.status !== "delivered") {
      return res.status(400).json({ message: "Only delivered orders can be returned" });
    }

    if (order.returnStatus !== "none") {
      return res.status(400).json({ message: `A return has already been ${order.returnStatus} for this order` });
    }

    const reason = (req.body.reason || "").trim();
    if (!reason) {
      return res.status(400).json({ message: "Please provide a reason for the return" });
    }

    order.returnStatus = "requested";
    order.returnReason = reason;
    order.returnRequestedAt = new Date();
    order.refundStatus = "pending";
    order.statusHistory.push({ status: "delivered", note: `Return requested by customer: ${reason}` });

    await order.save();
    res.json(order);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route PUT /api/orders/:id/return-decision (admin — approve or reject a return request)
exports.decideReturn = async (req, res) => {
  try {
    const { decision, note } = req.body; // decision: "approve" | "reject"
    if (!["approve", "reject"].includes(decision)) {
      return res.status(400).json({ message: "Decision must be 'approve' or 'reject'" });
    }

    const approve = decision === "approve";
    // Atomic switch, so a return can only be decided (and refunded) once
    const order = await Order.findOneAndUpdate(
      { _id: req.params.id, returnStatus: "requested", status: "delivered" },
      { $set: approve ? { returnStatus: "approved", status: "returned" } : { returnStatus: "rejected" } },
      { returnDocument: "after" }
    );
    if (!order) return res.status(400).json({ message: "No pending return request for this order" });

    order.returnDecisionAt = new Date();
    order.returnDecisionNote = note || "";

    if (approve) {
      await refundOrder(order, "returned", "Return approved by admin");
      await restock(order.items);
    } else {
      order.refundStatus = "not_applicable";
      order.statusHistory.push({
        status: order.status,
        note: `Return request rejected by admin${note ? `: ${note}` : ""}`,
      });
    }

    await order.save();
    res.json(order);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route GET /api/orders (admin)
exports.getAllOrders = async (req, res) => {
  try {
    const orders = await Order.find().populate("user", "name email").sort({ createdAt: -1 }).lean();
    res.json(orders);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route PUT /api/orders/:id/status (admin)
exports.updateOrderStatus = async (req, res) => {
  try {
    const { status } = req.body;
    // "returned" only happens through the return-decision route
    if (!["pending", "processing", "shipped", "delivered", "cancelled"].includes(status)) {
      return res.status(400).json({ message: "Invalid status" });
    }

    // Cancelled and returned orders are final
    const order = await Order.findOneAndUpdate(
      { _id: req.params.id, status: { $nin: NOT_A_SALE } },
      { $set: { status } },
      { returnDocument: "after" }
    );
    if (!order) {
      const exists = await Order.exists({ _id: req.params.id });
      return exists
        ? res.status(400).json({ message: "A cancelled or returned order cannot be changed" })
        : res.status(404).json({ message: "Order not found" });
    }

    const STATUS_UPDATE_NOTES = {
      pending: "Order confirmed and awaiting processing.",
      processing: "Your order is being packed by our team.",
      shipped: "Order has been handed over to the courier partner.",
      delivered: "Order has been delivered successfully.",
    };
    order.statusHistory.push({ status, note: STATUS_UPDATE_NOTES[status] || "Order status updated by our team." });
    if (status === "delivered") order.isPaid = true;

    if (status === "cancelled") {
      if (order.isPaid) await refundOrder(order, "cancelled", "Cancelled by admin");
      await restock(order.items);
    }

    await order.save();

    // Notify the customer for the statuses they'd actually want to know about.
    if (["shipped", "delivered", "cancelled"].includes(status)) {
      const User = require("../models/User");
      const customer = await User.findById(order.user).select("email name");
      if (customer) {
        const headings = {
          shipped: "Your order has shipped! 🚚",
          delivered: "Your order has been delivered ✅",
          cancelled: "Your order was cancelled",
        };
        sendEmail({
          to: customer.email,
          subject: `${headings[status]} — Order #${order._id.toString().slice(-6)}`,
          html: orderEmailHtml(order, headings[status]),
        }).catch(() => {});
      }
    }

    res.json(order);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route GET /api/orders/analytics (admin) — powers the Admin Dashboard charts
exports.getAnalytics = async (req, res) => {
  try {
    const [statusBreakdown, revenueByDay, topCategories, topSellingProducts, totals, commissionTotals] = await Promise.all([
      Order.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
      Order.aggregate([
        { $match: { status: { $nin: NOT_A_SALE }, createdAt: { $gte: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000) } } },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
            revenue: { $sum: "$totalAmount" },
            orders: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Order.aggregate([
        { $match: { status: { $nin: NOT_A_SALE } } },
        { $unwind: "$items" },
        {
          $lookup: {
            from: "products",
            localField: "items.product",
            foreignField: "_id",
            as: "productInfo",
          },
        },
        { $unwind: { path: "$productInfo", preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id: "$productInfo.category",
            unitsSold: { $sum: "$items.quantity" },
            revenue: { $sum: { $multiply: ["$items.price", "$items.quantity"] } },
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 6 },
      ]),
      // Top Selling Products — by units sold, across all orders
      Order.aggregate([
        { $match: { status: { $nin: NOT_A_SALE } } },
        { $unwind: "$items" },
        {
          $group: {
            _id: "$items.product",
            name: { $first: "$items.name" },
            unitsSold: { $sum: "$items.quantity" },
            revenue: { $sum: { $multiply: ["$items.price", "$items.quantity"] } },
          },
        },
        { $sort: { unitsSold: -1 } },
        { $limit: 5 },
      ]),
      Order.aggregate([
        { $match: { status: { $nin: NOT_A_SALE } } },
        { $group: { _id: null, totalRevenue: { $sum: "$totalAmount" }, totalOrders: { $sum: 1 } } },
      ]),
      // Platform commission earned from marketplace sellers' items (items with a
      // seller set). This is the "cut" the platform keeps on every third-party sale.
      Order.aggregate([
        { $match: { status: { $nin: NOT_A_SALE } } },
        { $unwind: "$items" },
        { $match: { "items.seller": { $ne: null } } },
        {
          $group: {
            _id: null,
            totalCommission: { $sum: "$items.commissionAmount" },
            totalSellerSalesValue: { $sum: { $multiply: ["$items.price", "$items.quantity"] } },
            unitsSoldBySellers: { $sum: "$items.quantity" },
          },
        },
      ]),
    ]);

    res.json({
      statusBreakdown,
      revenueByDay,
      topCategories,
      topSellingProducts,
      totalRevenue: totals[0]?.totalRevenue || 0,
      totalOrders: totals[0]?.totalOrders || 0,
      platformCommission: {
        totalCommission: commissionTotals[0]?.totalCommission || 0,
        totalSellerSalesValue: commissionTotals[0]?.totalSellerSalesValue || 0,
        unitsSoldBySellers: commissionTotals[0]?.unitsSoldBySellers || 0,
      },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route GET /api/orders/seller/earnings (any logged-in user)
// Powers the "Earnings" panel in the Seller Hub — how much this user has
// sold, how much the platform's commission took, and their net payout.
exports.getSellerEarnings = async (req, res) => {
  try {
    const sellerId = req.user._id;

    const [summary, recentSales] = await Promise.all([
      Order.aggregate([
        { $match: { status: { $nin: NOT_A_SALE } } },
        { $unwind: "$items" },
        { $match: { "items.seller": sellerId } },
        {
          $group: {
            _id: null,
            totalSalesValue: { $sum: { $multiply: ["$items.price", "$items.quantity"] } },
            totalCommission: { $sum: "$items.commissionAmount" },
            totalEarnings: { $sum: "$items.sellerEarning" },
            unitsSold: { $sum: "$items.quantity" },
            ordersCount: { $addToSet: "$_id" },
          },
        },
      ]),
      Order.aggregate([
        { $unwind: "$items" },
        { $match: { "items.seller": sellerId } },
        { $sort: { createdAt: -1 } },
        { $limit: 10 },
        {
          $project: {
            orderId: "$_id",
            createdAt: 1,
            status: 1,
            name: "$items.name",
            quantity: "$items.quantity",
            price: "$items.price",
            commissionAmount: "$items.commissionAmount",
            sellerEarning: "$items.sellerEarning",
          },
        },
      ]),
    ]);

    const s = summary[0];
    res.json({
      totalSalesValue: s?.totalSalesValue || 0,
      totalCommission: s?.totalCommission || 0,
      totalEarnings: s?.totalEarnings || 0,
      unitsSold: s?.unitsSold || 0,
      ordersCount: s?.ordersCount?.length || 0,
      commissionRate: (await Settings.findOne().lean())?.sellerCommissionRate ?? 10,
      recentSales,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
