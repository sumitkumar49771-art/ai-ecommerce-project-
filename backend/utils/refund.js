const razorpay = require("../config/razorpay");
const { cashfreeRequest } = require("../config/cashfree");

// Sends the money back through whichever gateway took it. Throws if the
// gateway refuses, so callers never record a refund that did not happen.
async function refundPayment({ gateway, razorpayPaymentId, cashfreeOrderId, amount }) {
  if (gateway === "cashfree" && cashfreeOrderId) {
    const refund = await cashfreeRequest(`/orders/${cashfreeOrderId}/refunds`, {
      method: "POST",
      body: JSON.stringify({
        refund_amount: Number(amount.toFixed(2)),
        refund_id: `refund_${Date.now()}`,
      }),
    });
    return { gateway: "cashfree", refundId: refund.refund_id || refund.cf_refund_id };
  }
  if (razorpayPaymentId) {
    const refund = await razorpay.payments.refund(razorpayPaymentId, {
      amount: Math.round(amount * 100), // paise
      speed: "optimum",
    });
    return { gateway: "razorpay", refundId: refund.id };
  }
  throw new Error("No gateway payment reference on this order");
}

module.exports = { refundPayment };
