const Cart = require("../models/Cart");

// Loads the user's cart and drops lines that must never reach checkout:
// deleted products and quantities that are not positive whole numbers.
async function getValidCart(userId) {
  const cart = await Cart.findOne({ user: userId }).populate("items.product");
  if (!cart) return null;
  const valid = cart.items.filter((i) => i.product && Number.isInteger(i.quantity) && i.quantity > 0);
  if (valid.length !== cart.items.length) {
    cart.items = valid;
    await cart.save();
  }
  return cart;
}

module.exports = { getValidCart };
