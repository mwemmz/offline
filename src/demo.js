// Demo shops that fill the directory so the app can be shown without setting everything up by hand.
// They are accounts nobody can log in to (the phone is not a number). Switch them off with DEMO_SHOPS=false.
const K = (n) => Math.round(n * 100);

// [name, price in kwacha, icon, stock (null = not counted), tag, available]
export const DEMO_SHOPS = [
  {
    phone: 'DEMO-01', name: 'Mama Bwalya Groceries', area: 'Chelston', icon: '🛒', hue: 28, category: 'Groceries',
    tagline: 'Everyday staples at fair prices', rating: 47, hours: '06:30–20:00', prep: 5, base: 412, open: 1,
    products: [
      ['Bread loaf', 16, '🍞', 24, 'Popular'], ['Eggs (tray of 30)', 58, '🥚', 9], ['Mealie meal 10kg', 145, '🌽', 6],
      ['Cooking oil 2L', 78, '🛍️', null], ['Sugar 2kg', 52, '🍬', null], ['Salt 1kg', 9, '🧂', null],
      ['Rice 2kg', 62, '🍚', 0, null, 0], ['Tin fish', 24, '🐟', 40], ['Laundry soap', 12, '🧼', null],
    ],
  },
  {
    phone: 'DEMO-02', name: 'Chanda’s Chicken & Chips', area: 'Kabulonga', icon: '🍗', hue: 5, category: 'Food & drink',
    tagline: 'Hot, crispy, ready in minutes', rating: 46, hours: '10:00–22:00', prep: 12, base: 903, open: 1,
    products: [
      ['Quarter chicken & chips', 55, '🍗', null, 'Popular'], ['Chicken burger', 38, '🍔', null], ['Chips (small)', 20, '🍟', null],
      ['Nshima & beef stew', 42, '🍲', null], ['Kapenta & nshima', 36, '🐟', null], ['Chicken wings (6)', 45, '🍗', null, 'New'],
      ['Soft drink', 10, '🥤', 60], ['Water 500ml', 7, '💧', 80],
    ],
  },
  {
    phone: 'DEMO-03', name: 'Kabwata Pharmacy', area: 'Kabwata', icon: '💊', hue: 185, category: 'Health',
    tagline: 'Over-the-counter care, open late', rating: 48, hours: '08:00–21:00', prep: 4, base: 267, open: 1,
    products: [
      ['Paracetamol (16)', 14, '💊', 100], ['Vitamin C', 35, '💊', 30], ['Hand sanitiser', 28, '🧴', 25],
      ['Plasters (20)', 15, '🩹', 50], ['ORS sachet', 8, '💧', 90, 'Popular'], ['Thermometer', 65, '🌡️', 4],
      ['Sanitary pads', 22, '🛍️', 40], ['Cough lozenges', 18, '💊', 35],
    ],
  },
  {
    phone: 'DEMO-04', name: 'Airtime & Data Hub', area: 'Cairo Road', icon: '📱', hue: 262, category: 'Airtime & data',
    tagline: 'Top up in seconds, all networks', rating: 47, hours: '07:00–19:00', prep: 2, base: 1284, open: 1,
    products: [
      ['Airtel airtime K10', 10, '📱', null, 'Popular'], ['MTN airtime K10', 10, '📱', null], ['Zamtel airtime K10', 10, '📱', null],
      ['Airtel airtime K50', 50, '📱', null], ['MTN 2GB bundle', 30, '📶', null], ['Airtel 5GB bundle', 60, '📶', null],
      ['Phone charger cable', 35, '🔌', 14], ['Earphones', 45, '🎧', 9, 'New'],
    ],
  },
  {
    phone: 'DEMO-05', name: 'Kamwala Fresh Market', area: 'Kamwala', icon: '🥬', hue: 120, category: 'Groceries',
    tagline: 'Straight from the farm to your pot', rating: 45, hours: '06:00–18:00', prep: 8, base: 358, open: 1,
    products: [
      ['Tomatoes 1kg', 18, '🍅', 30], ['Onions 1kg', 15, '🧅', 28], ['Rape bundle', 6, '🥬', 60, 'Popular'],
      ['Irish potatoes 2kg', 32, '🥔', 20], ['Bananas (bunch)', 20, '🍌', 15], ['Kapenta 250g', 30, '🐟', 12],
      ['Mangoes (4)', 25, '🥭', 18, 'New'], ['Groundnuts 500g', 22, '🥜', 25],
    ],
  },
  {
    phone: 'DEMO-06', name: 'Cairo Road Barber', area: 'Cairo Road', icon: '✂️', hue: 300, category: 'Services',
    tagline: 'Sharp cuts, no waiting', rating: 49, hours: '08:00–18:00', prep: 20, base: 521, open: 0,
    products: [
      ['Haircut', 40, '✂️', null, 'Popular'], ['Fade', 60, '✂️', null], ['Beard trim', 25, '✂️', null],
      ['Kids cut', 30, '✂️', null], ['Shave', 35, '✂️', null], ['Wash & style', 45, '✂️', null],
    ],
  },
  {
    phone: 'DEMO-07', name: 'Mtendere Hardware', area: 'Mtendere', icon: '🔧', hue: 55, category: 'Hardware & office',
    tagline: 'Everything for the job', rating: 44, hours: '07:30–17:30', prep: 6, base: 189, open: 1,
    products: [
      ['Cement 50kg', 160, '🧱', 10], ['Nails 1kg', 28, '🔩', 40], ['Paint 1L', 85, '🎨', 16], ['Padlock', 45, '🔒', 22],
      ['Hammer', 70, '🔨', 8], ['Tape measure', 38, '🔧', 12], ['Light bulb', 18, '💡', 70, 'Popular'], ['Extension cord', 95, '🔌', 7],
    ],
  },
  {
    phone: 'DEMO-08', name: 'Lusaka Bakery & Coffee', area: 'Woodlands', icon: '☕', hue: 75, category: 'Food & drink',
    tagline: 'Fresh buns every morning', rating: 48, hours: '06:00–19:00', prep: 6, base: 640, open: 1,
    products: [
      ['Fresh buns (6)', 15, '🍞', 50, 'Popular'], ['Scone & jam', 12, '🥐', 30], ['Meat pie', 22, '🥐', 24], ['Cake slice', 25, '🍰', 16],
      ['Coffee', 20, '☕', null], ['Tea', 12, '☕', null], ['Croissant', 18, '🥐', 20], ['Birthday cake', 180, '🍰', 2, 'New'],
    ],
  },
  {
    phone: 'DEMO-09', name: 'Woodlands Print & Stationery', area: 'Woodlands', icon: '🖨️', hue: 215, category: 'Hardware & office',
    tagline: 'Print, copy, laminate, done', rating: 46, hours: '08:00–17:00', prep: 10, base: 305, open: 1,
    products: [
      ['Photocopy ×10', 10, '🖨️', null], ['Colour print A4', 5, '🖨️', null], ['Notebook A4', 22, '📓', 60], ['Pens (pack of 10)', 18, '🖊️', 45],
      ['Flash disk 16GB', 95, '💾', 11], ['Lamination A4', 8, '🖨️', null, 'Popular'], ['Calculator', 55, '🛍️', 9], ['Envelopes (20)', 12, '📓', 35],
    ],
  },
  {
    phone: 'DEMO-10', name: 'Manda Hill Juice Bar', area: 'Manda Hill', icon: '🥤', hue: 345, category: 'Food & drink',
    tagline: 'Cold-pressed, no sugar added', rating: 47, hours: '09:00–20:00', prep: 7, base: 276, open: 1,
    products: [
      ['Mango juice', 25, '🥭', null, 'Popular'], ['Orange juice', 22, '🥤', null], ['Green smoothie', 35, '🥬', null, 'New'],
      ['Baobab shake', 32, '🥤', null], ['Pineapple & ginger', 28, '🥤', null], ['Water 500ml', 7, '💧', 80], ['Fruit cup', 30, '🍌', 20],
    ],
  },
];

export const demoRows = () => DEMO_SHOPS.map((s) => ({
  ...s,
  products: s.products.map(([name, price, icon, stock = null, tag = null, available = 1]) => ({ name, price: K(price), icon, stock, tag, available })),
}));
