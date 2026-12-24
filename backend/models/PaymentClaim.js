const mongoose = require("mongoose");

// One document per gateway order. The unique _id makes sure a payment can
// only ever be used (or refunded) once, even with two requests at the same time.
const paymentClaimSchema = new mongoose.Schema(
  {
    _id: String, // "<gateway>:<gateway order id>"
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    note: String, // set when the order failed: refunded, or needs manual refund
  },
  { timestamps: true }
);

module.exports = mongoose.model("PaymentClaim", paymentClaimSchema);
