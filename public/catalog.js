// Shared by the Worker and the app: the lists a shop can choose its look from.
export const CATEGORIES = ['Groceries', 'Food & drink', 'Health', 'Airtime & data', 'Services', 'Hardware & office'];
export const SHOP_ICONS = ['🛒', '🥬', '🍗', '☕', '🥤', '🍞', '💊', '📱', '✂️', '🔧', '🖨️', '👗', '🏪', '📚'];
export const PRODUCT_ICONS = [
  '🍞', '🥚', '🌽', '🍚', '🧂', '🍬', '🐟', '🧼', '🍅', '🧅', '🥬', '🥔', '🍌', '🥭', '🥜', '🍗', '🍔', '🍟', '🍲', '🥤',
  '💧', '☕', '🥐', '🍰', '💊', '🧴', '🩹', '🌡️', '📱', '📶', '🔌', '🎧', '✂️', '🧱', '🔩', '🎨', '🔒', '🔨', '💡', '📓', '🖊️', '💾', '🛍️',
];
// A colour for shops that did not choose one: stable per name.
export const hueFor = (name) => [...String(name)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
