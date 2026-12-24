// Only these fields may be set by a seller. Rating, views, review count and
// owner are controlled by the server.
const SELLER_FIELDS = [
  "name", "description", "price", "originalPrice", "category",
  "brand", "tags", "image", "icon", "stock",
];

function pickSellerFields(body) {
  const data = {};
  SELLER_FIELDS.forEach((key) => {
    if (body[key] !== undefined) data[key] = body[key];
  });
  return data;
}

// Returns an error message, or null if the values are acceptable
function checkProductInput(data) {
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  if (data.price !== undefined && !(num(data.price) && data.price > 0)) return "Price must be more than 0";
  if (data.originalPrice != null && !(num(data.originalPrice) && data.originalPrice >= 0)) return "Original price cannot be negative";
  if (data.stock !== undefined && !(Number.isInteger(data.stock) && data.stock >= 0)) return "Stock must be 0 or more";
  if (data.image && !/^(https?:\/\/|data:image\/|[^:]*$)/i.test(data.image)) return "Image must be a web link";
  return null;
}

module.exports = { pickSellerFields, checkProductInput };
