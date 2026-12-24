const Cart = require("../models/Cart");
const Product = require("../models/Product");
const { getValidCart } = require("../utils/cartItems");

const isValidQty = (q) => Number.isInteger(q) && q > 0 && q <= 100;
const badQty = { message: "Quantity must be a whole number between 1 and 100" };

// @route GET /api/cart
exports.getCart = async (req, res) => {
  try {
    let cart = await getValidCart(req.user._id);
    if (!cart) cart = await Cart.create({ user: req.user._id, items: [] });
    res.json(cart);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route POST /api/cart
exports.addToCart = async (req, res) => {
  try {
    const { productId, quantity = 1 } = req.body;
    if (!isValidQty(quantity)) return res.status(400).json(badQty);
    // Both lookups at the same time: one database wait instead of two
    const [product, found] = await Promise.all([
      Product.findById(productId).select("stock").lean(),
      Cart.findOne({ user: req.user._id }),
    ]);
    if (!product) return res.status(404).json({ message: "Product not found" });

    const cart = found || (await Cart.create({ user: req.user._id, items: [] }));
    cart.items = cart.items.filter((i) => i.quantity > 0); // old bad lines cannot be saved

    const existingItem = cart.items.find((i) => i.product.toString() === productId);
    const newQuantity = (existingItem?.quantity || 0) + quantity;
    if (!isValidQty(newQuantity)) return res.status(400).json(badQty);
    if (newQuantity > product.stock) {
      return res.status(400).json({ message: `Only ${product.stock} left in stock` });
    }

    if (existingItem) {
      existingItem.quantity += quantity;
    } else {
      cart.items.push({ product: productId, quantity });
    }

    await cart.save();
    const populated = await cart.populate("items.product");
    res.json(populated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route PUT /api/cart/:productId
exports.updateCartItem = async (req, res) => {
  try {
    const { quantity } = req.body;
    if (!isValidQty(quantity)) return res.status(400).json(badQty);
    const cart = await Cart.findOne({ user: req.user._id });
    if (!cart) return res.status(404).json({ message: "Cart not found" });

    const item = cart.items.find((i) => i.product.toString() === req.params.productId);
    if (!item) return res.status(404).json({ message: "Item not in cart" });

    item.quantity = quantity;
    await cart.save();
    const populated = await cart.populate("items.product");
    res.json(populated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route DELETE /api/cart/:productId
exports.removeFromCart = async (req, res) => {
  try {
    const cart = await Cart.findOne({ user: req.user._id });
    if (!cart) return res.status(404).json({ message: "Cart not found" });

    cart.items = cart.items.filter((i) => i.product.toString() !== req.params.productId);
    await cart.save();
    const populated = await cart.populate("items.product");
    res.json(populated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
